/**
 * 清单合成与归属（`TRD.md` §18.6）：出厂那几条在代码里、用户自建的在库里，列表读口把两份合成一份。
 *
 * 判据为什么是这几条：它们各自对应一条会静默错掉的事 —— 出厂那几条不见了（清单漏了一半）、同一 id
 * 出现两行（客户端按 id 取到哪一条看运气）、删掉出厂那一条之后它「又回来了」（用户以为删掉了，其实
 * 从来没删成）、库里躺着一份出厂同款的副本（于是「出厂那一份」有两个来源）。
 *
 * 台面是一台真 `App`（真的 `Store` 三组、注入的 `testSeed` 那一份出厂清单），三组过程走
 * `models.*` 那一组。
 */
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import { coreHandlers } from "../link/coreProcedures.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { listEndpoints, listImageModels, listModels } from "./catalog.js";
import { pathsUnder, tempDir, testSeed } from "../../test/bed.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await one.app.stop();
});

/** 一台根：`testSeed` 那一份出厂清单（一条端点 `test-endpoint` 与一条模型 `test-model`，图片模型那一份是空的） */
async function testbed(seed = testSeed()): Promise<App> {
  const root = await tempDir("agents-catalog-");
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => ({ version: 2 }), write: async () => {} },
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

    await coreHandlers(app)["models.endpoints.create"](
      { endpoint: { id: "ep", name: "EP", apiKey: "", baseUrl: "http://127.0.0.1:1/v1", description: "" } },
      { app },
    );
    await coreHandlers(app)["models.text.create"](
      { model: { id: "mine", endpointId: "ep", modelName: "mine", family: "chat-completions" } },
      { app },
    );

    // 库里只有用户那两条（端点与模型）；出厂那几条一条都没被写进去
    expect(app.store.models.list().map((row) => row.id)).toEqual(["mine"]);
    expect(app.store.endpoints.list().map((row) => row.id)).toEqual(["ep"]);
    expect(listModels(app).map((row) => row.id)).toEqual([...factoryIds, "mine"]);
  });

  it("用户自建的那几条跟在前头那几条后面，次序是写入的先后", async () => {
    const app = await testbed();
    const factoryIds = listModels(app).map((row) => row.id);

    await coreHandlers(app)["models.endpoints.create"](
      { endpoint: { id: "ep", name: "EP", apiKey: "", baseUrl: "http://127.0.0.1:1/v1", description: "" } },
      { app },
    );
    for (const id of ["m-b", "m-a"]) {
      await coreHandlers(app)["models.text.create"](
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

    // 自己建一条端点（出厂端点上的模型由代码提供，那一道更早就拦下了），再拿出厂那条的 id 建
    await coreHandlers(app)["models.endpoints.create"](
      { endpoint: { id: "ep", name: "EP", apiKey: "", baseUrl: "http://127.0.0.1:1/v1", description: "" } },
      { app },
    );
    await expect(
      coreHandlers(app)["models.text.create"](
        { model: { id: factoryModel.id, endpointId: "ep", modelName: "x", family: "chat-completions" } },
        { app },
      ),
    ).rejects.toMatchObject({ code: "model-exists" });
    expect(app.store.models.get(factoryModel.id)).toBeUndefined();
  });

  it("改一条出厂端点（填上钥匙）：库里落一条覆盖行，它在出厂那一条的次序位置上", async () => {
    const app = await testbed();
    const factoryEndpoint = testSeed().config.endpoints[0]!;

    await coreHandlers(app)["models.endpoints.update"](
      { id: factoryEndpoint.id, change: { apiKey: "sk-user" } },
      { app },
    );

    expect(app.store.endpoints.get(factoryEndpoint.id)?.apiKey).toBe("sk-user");
    // 位置不动：还是出厂那一列里它原来那一格（合并只认 id）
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
      coreHandlers(app)["models.text.delete"]({ id: factoryModel.id }, { app }),
    ).rejects.toMatchObject({ code: "model-on-catalog-endpoint" });
    expect(listModels(app).map((row) => row.id)).toContain(factoryModel.id);
  });

  it("删一条出厂端点：拒（`endpoint-factory-managed`），它还在清单里", async () => {
    const app = await testbed();
    const factoryEndpoint = testSeed().config.endpoints[0]!;

    await expect(
      coreHandlers(app)["models.endpoints.delete"]({ id: factoryEndpoint.id }, { app }),
    ).rejects.toMatchObject({ code: "endpoint-factory-managed" });
    expect(listEndpoints(app).map((row) => row.id)).toContain(factoryEndpoint.id);
  });

  it("出厂那一条图片模型：改过之后归用户（库里一条覆盖行），`reset` 把它交回去", async () => {
    // `testSeed` 的图片模型那一份是空的：这一条自己给一条出厂的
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

    await coreHandlers(app)["models.image.update"](
      { id: factoryImage.id, change: { defaultQuality: "standard" } },
      { app },
    );
    expect(app.store.imageModels.get(factoryImage.id)?.defaultQuality).toBe("standard");
    // `custom` 在库里没有位置（归属看行住哪一边）
    expect(app.store.imageModels.get(factoryImage.id)).not.toHaveProperty("custom");
    expect(listImageModels(app).find((row) => row.id === factoryImage.id)).toMatchObject({
      defaultQuality: "standard",
    });

    await coreHandlers(app)["models.image.reset"]({ id: factoryImage.id }, { app });
    expect(app.store.imageModels.get(factoryImage.id)).toBeUndefined();
    expect(listImageModels(app).find((row) => row.id === factoryImage.id)).toEqual(factoryImage);
  });
});
