import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { listEndpoints, listImageModels, listModels } from "./catalog.js";
import { pathsUnder, tempDir, testSeed } from "../../../test/bed.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await one.app.stop();
});

async function testbed(seed = testSeed()): Promise<App> {
  const root = await tempDir("agents-catalog-");
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths: pathsUnder(root),
    seed,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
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

    await app.models.createEndpoint({
      id: "ep",
      name: "EP",
      apiKey: "",
      baseUrl: "http://127.0.0.1:1/v1",
      description: "",
    });
    await app.models.createTextModel({
      id: "mine",
      endpointId: "ep",
      modelName: "mine",
      family: "chat-completions",
    });

    expect(app.store.models.list().map((row) => row.id)).toEqual(["mine"]);
    expect(app.store.endpoints.list().map((row) => row.id)).toEqual(["ep"]);
    expect(listModels(app).map((row) => row.id)).toEqual([...factoryIds, "mine"]);
  });

  it("用户自建的那几条跟在前头那几条后面，次序是写入的先后", async () => {
    const app = await testbed();
    const factoryIds = listModels(app).map((row) => row.id);

    await app.models.createEndpoint({
      id: "ep",
      name: "EP",
      apiKey: "",
      baseUrl: "http://127.0.0.1:1/v1",
      description: "",
    });
    for (const id of ["m-b", "m-a"]) {
      await app.models.createTextModel({
        id,
        endpointId: "ep",
        modelName: id,
        family: "chat-completions",
      });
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

    await app.models.createEndpoint({
      id: "ep",
      name: "EP",
      apiKey: "",
      baseUrl: "http://127.0.0.1:1/v1",
      description: "",
    });
    await expect(
      app.models.createTextModel({
        id: factoryModel.id,
        endpointId: "ep",
        modelName: "x",
        family: "chat-completions",
      }),
    ).rejects.toMatchObject({ code: "model-exists" });
    expect(app.store.models.get(factoryModel.id)).toBeUndefined();
  });

  it("改一条出厂端点（填上钥匙）：库里落一条覆盖行，它在出厂那一条的次序位置上", async () => {
    const app = await testbed();
    const factoryEndpoint = testSeed().config.endpoints[0]!;

    await app.models.updateEndpoint(factoryEndpoint.id, { apiKey: "sk-user" });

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

    await expect(app.models.removeTextModel(factoryModel.id)).rejects.toMatchObject({
      code: "model-on-catalog-endpoint",
    });
    expect(listModels(app).map((row) => row.id)).toContain(factoryModel.id);
  });

  it("删一条出厂端点：拒（`endpoint-factory-managed`），它还在清单里", async () => {
    const app = await testbed();
    const factoryEndpoint = testSeed().config.endpoints[0]!;

    await expect(app.models.removeEndpoint(factoryEndpoint.id)).rejects.toMatchObject({
      code: "endpoint-factory-managed",
    });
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

    await app.models.updateImageModel(factoryImage.id, { defaultQuality: "standard" });
    expect(app.store.imageModels.get(factoryImage.id)?.defaultQuality).toBe("standard");

    expect(app.store.imageModels.get(factoryImage.id)).not.toHaveProperty("custom");
    expect(listImageModels(app).find((row) => row.id === factoryImage.id)).toMatchObject({
      defaultQuality: "standard",
    });

    await app.models.resetImageModel(factoryImage.id);
    expect(app.store.imageModels.get(factoryImage.id)).toBeUndefined();
    expect(listImageModels(app).find((row) => row.id === factoryImage.id)).toEqual(factoryImage);
  });

  it("出厂图片模型：无论是否改过都删不掉（image-model-factory-managed）", async () => {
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

    await expect(app.models.removeImageModel("factory-image")).rejects.toMatchObject({
      code: "image-model-factory-managed",
    });

    await app.models.updateImageModel("factory-image", { defaultQuality: "standard" });
    await expect(app.models.removeImageModel("factory-image")).rejects.toMatchObject({
      code: "image-model-factory-managed",
    });
  });
});
