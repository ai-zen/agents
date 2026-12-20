import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { modelsController } from "./controller.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { listEndpoints, listImageModels, listModels } from "./catalog.js";
import { pathsUnder, tempDir, testSeed } from "../../../test/bed.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await one.app.stop();
});

async function testbed(seed = testSeed()): Promise<App> {
  const root = await tempDir("agents-catalog-");
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    settings: { read: async () => "", write: async () => {} },
    paths: pathsUnder(root),
    seed,
    log: { warn: () => undefined, error: () => undefined },
  });
  await app.start();
  opened.push({ root, app });
  return app;
}

describe("清单合成：出厂在前、用户自建在后", () => {
  it("库里一行都没有时清单就是出厂那一份；写过之后库里只有用户那几条", async () => {
    const app = await testbed();
    const factoryIds = testSeed().config.models.map((row) => row.id);

    expect(listModels(app).map((row) => row.id)).toEqual(factoryIds);
    expect(app.store.models.list()).toEqual([]);

    await modelsController["models.endpoints.create"].call(
      {
        endpoint: {
          id: "ep",
          name: "EP",
          apiKey: "",
          baseUrl: "http://127.0.0.1:1/v1",
          description: "",
        },
      },
      { app },
    );
    await modelsController["models.text.create"].call(
      { model: { id: "mine", endpointId: "ep", modelName: "mine", family: "chat-completions" } },
      { app },
    );

    expect(app.store.models.list().map((row) => row.id)).toEqual(["mine"]);
    expect(app.store.endpoints.list().map((row) => row.id)).toEqual(["ep"]);
    expect(listModels(app).map((row) => row.id)).toEqual([...factoryIds, "mine"]);
  });

  it("用户自建的那几条跟在前头那几条后面，次序是写入的先后", async () => {
    const app = await testbed();
    const factoryIds = listModels(app).map((row) => row.id);

    await modelsController["models.endpoints.create"].call(
      {
        endpoint: {
          id: "ep",
          name: "EP",
          apiKey: "",
          baseUrl: "http://127.0.0.1:1/v1",
          description: "",
        },
      },
      { app },
    );
    for (const id of ["m-b", "m-a"]) {
      await modelsController["models.text.create"].call(
        { model: { id, endpointId: "ep", modelName: id, family: "chat-completions" } },
        { app },
      );
    }

    expect(listModels(app).map((row) => row.id)).toEqual([...factoryIds, "m-b", "m-a"]);
    expect(listEndpoints(app).map((row) => row.id)).toEqual([
      ...testSeed().config.endpoints.map((row) => row.id),
      "ep",
    ]);
  });

  it("同一个 id 撞上出厂那一条：建不了（拒），句子点清它不是用户自己的那一条", async () => {
    const app = await testbed();
    const factoryModel = testSeed().config.models[0]!;

    await modelsController["models.endpoints.create"].call(
      {
        endpoint: {
          id: "ep",
          name: "EP",
          apiKey: "",
          baseUrl: "http://127.0.0.1:1/v1",
          description: "",
        },
      },
      { app },
    );
    await expect(
      modelsController["models.text.create"].call(
        {
          model: {
            id: factoryModel.id,
            endpointId: "ep",
            modelName: "x",
            family: "chat-completions",
          },
        },
        { app },
      ),
    ).rejects.toMatchObject({ code: "model-exists" });
    expect(app.store.models.get(factoryModel.id)).toBeUndefined();
  });

  it("改一条出厂端点（填上钥匙）：库里落一条覆盖行，它在出厂那一条的次序位置上", async () => {
    const app = await testbed();
    const factoryEndpoint = testSeed().config.endpoints[0]!;

    await modelsController["models.endpoints.update"].call(
      { id: factoryEndpoint.id, change: { apiKey: "sk-user" } },
      { app },
    );

    expect(app.store.endpoints.get(factoryEndpoint.id)?.apiKey).toBe("sk-user");

    expect(listEndpoints(app).map((row) => row.id)).toEqual(
      testSeed().config.endpoints.map((row) => row.id),
    );
    expect(listEndpoints(app)[0]?.apiKey).toBe("sk-user");
  });
});

describe("出厂那几条删不掉（「删了会回来」的答案：它从来没被删过）", () => {
  it("删一条出厂模型：拒（`model-on-catalog-endpoint`），它还在清单里", async () => {
    const app = await testbed();
    const factoryModel = testSeed().config.models[0]!;

    await expect(
      modelsController["models.text.delete"].call({ id: factoryModel.id }, { app }),
    ).rejects.toMatchObject({ code: "model-on-catalog-endpoint" });
    expect(listModels(app).map((row) => row.id)).toContain(factoryModel.id);
  });

  it("删一条出厂端点：拒（`endpoint-factory-managed`），它还在清单里", async () => {
    const app = await testbed();
    const factoryEndpoint = testSeed().config.endpoints[0]!;

    await expect(
      modelsController["models.endpoints.delete"].call({ id: factoryEndpoint.id }, { app }),
    ).rejects.toMatchObject({ code: "endpoint-factory-managed" });
    expect(listEndpoints(app).map((row) => row.id)).toContain(factoryEndpoint.id);
  });

  it("出厂那一条图片模型：改过之后归用户（库里一条覆盖行），`reset` 把它交回去", async () => {
    const seed = testSeed();
    const withImage = {
      ...seed,
      config: {
        ...seed.config,
        imageModels: [
          {
            id: "factory-image",
            name: "F",
            endpointId: "test-endpoint",
            modelName: "f",
            defaultSize: "1024x1024",
          },
        ],
        defaultImageModel: "factory-image",
      },
    };
    const app = await testbed(withImage);
    const factoryImage = withImage.config.imageModels[0]!;

    await modelsController["models.image.update"].call(
      { id: factoryImage.id, change: { defaultQuality: "standard" } },
      { app },
    );
    expect(app.store.imageModels.get(factoryImage.id)?.defaultQuality).toBe("standard");

    expect(app.store.imageModels.get(factoryImage.id)).not.toHaveProperty("custom");
    expect(listImageModels(app).find((row) => row.id === factoryImage.id)).toMatchObject({
      defaultQuality: "standard",
    });

    await modelsController["models.image.reset"].call({ id: factoryImage.id }, { app });
    expect(app.store.imageModels.get(factoryImage.id)).toBeUndefined();
    expect(listImageModels(app).find((row) => row.id === factoryImage.id)).toEqual(factoryImage);
  });
});
