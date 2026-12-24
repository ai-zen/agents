import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { listEndpoints, listImageModels, listModels } from "./catalog.js";
import { pathsUnder, tempDir, testSeed } from "../../../test/bed.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import type { Paths } from "../../app/App.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

async function testbed(seed = testSeed()): Promise<{ app: App; paths: Paths }> {
  const root = await tempDir("agents-catalog-");
  const paths = pathsUnder(root);
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  await app.start();
  opened.push({ root, app });
  return { app, paths };
}

async function fileRows(paths: Paths): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(paths.modelsFile, "utf-8")) as Record<string, unknown>;
}

describe("models.json：出厂在前、文件覆盖、文件独有的排在后面", () => {
  it("文件不存在时清单就是出厂那一份；写过之后文件只有用户那几条，权限 0600", async () => {
    const { app, paths } = await testbed();
    const factoryIds = testSeed().models.textModels.map((row) => row.id);

    expect(listModels(app).map((row) => row.id)).toEqual(factoryIds);
    expect(await readFile(paths.modelsFile, "utf-8").catch(() => "")).toBe("");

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

    expect(listModels(app).map((row) => row.id)).toEqual([...factoryIds, "mine"]);
    const doc = await fileRows(paths);
    expect((doc.endpoints as { id: string }[]).map((row) => row.id)).toEqual(["ep"]);
    expect((doc.textModels as { id: string }[]).map((row) => row.id)).toEqual(["mine"]);
    expect((doc.imageModels as unknown[]).length).toBe(0);
    expect((await stat(paths.modelsFile)).mode & 0o777).toBe(0o600);
  });

  it("用户自建的那几条跟在前头那几条后面，次序是写入的先后", async () => {
    const { app } = await testbed();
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
      ...testSeed().models.endpoints.map((row) => row.id),
      "ep",
    ]);
  });

  it("同一个 id 撞上出厂那一条：建不了（拒），文件里也没有该行", async () => {
    const { app, paths } = await testbed();
    const factoryModel = testSeed().models.textModels[0]!;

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
    const doc = await fileRows(paths);
    expect((doc.textModels as { id: string }[]).some((row) => row.id === factoryModel.id)).toBe(
      false,
    );
  });

  it("改一条出厂端点（填上钥匙）：文件落一条覆盖行，它在出厂那一条的次序位置上", async () => {
    const { app, paths } = await testbed();
    const factoryEndpoint = testSeed().models.endpoints[0]!;

    await app.models.updateEndpoint(factoryEndpoint.id, { apiKey: "sk-user" });

    const doc = await fileRows(paths);
    expect(
      (doc.endpoints as { id: string; apiKey: string }[]).find(
        (row) => row.id === factoryEndpoint.id,
      )?.apiKey,
    ).toBe("sk-user");
    expect(listEndpoints(app).map((row) => row.id)).toEqual(
      testSeed().models.endpoints.map((row) => row.id),
    );
    expect(listEndpoints(app).find((row) => row.id === factoryEndpoint.id)?.apiKey).toBe("sk-user");
    expect(app.models.endpoint(factoryEndpoint.id)?.apiKey).toBe("sk-user");
  });
});

describe("出厂那几条删不掉", () => {
  it("删一条出厂模型：拒（`model-on-catalog-endpoint`），它还在清单里", async () => {
    const { app } = await testbed();
    const factoryModel = testSeed().models.textModels[0]!;

    await expect(app.models.removeTextModel(factoryModel.id)).rejects.toMatchObject({
      code: "model-on-catalog-endpoint",
    });
    expect(listModels(app).map((row) => row.id)).toContain(factoryModel.id);
  });

  it("删一条出厂端点：拒（`endpoint-factory-managed`），它还在清单里", async () => {
    const { app } = await testbed();
    const factoryEndpoint = testSeed().models.endpoints[0]!;

    await expect(app.models.removeEndpoint(factoryEndpoint.id)).rejects.toMatchObject({
      code: "endpoint-factory-managed",
    });
    expect(listEndpoints(app).map((row) => row.id)).toContain(factoryEndpoint.id);
  });

  it("出厂那一条图片模型：改过之后归用户（文件一条覆盖行），`reset` 把它交回去", async () => {
    const seed = testSeed();
    const withImage = {
      ...seed,
      models: {
        ...seed.models,
        imageModels: [
          {
            id: "factory-image",
            name: "F",
            endpointId: "test-endpoint",
            modelName: "f",
            defaultSize: "1024x1024",
          },
        ],
      },
      settings: { ...seed.settings, defaultImageModel: "factory-image" },
    };
    const { app, paths } = await testbed(withImage);
    const factoryImage = withImage.models.imageModels[0]!;

    await app.models.updateImageModel(factoryImage.id, { defaultQuality: "standard" });
    expect((await fileRows(paths)).imageModels as unknown[]).toHaveLength(1);

    expect(listImageModels(app).find((row) => row.id === factoryImage.id)).toMatchObject({
      defaultQuality: "standard",
    });

    await app.models.resetImageModel(factoryImage.id);
    expect((await fileRows(paths)).imageModels as unknown[]).toHaveLength(0);
    expect(listImageModels(app).find((row) => row.id === factoryImage.id)).toEqual(factoryImage);
  });

  it("出厂图片模型：无论是否改过都删不掉（image-model-factory-managed）", async () => {
    const seed = testSeed();
    const withImage = {
      ...seed,
      models: {
        ...seed.models,
        imageModels: [
          {
            id: "factory-image",
            name: "F",
            endpointId: "test-endpoint",
            modelName: "f",
            defaultSize: "1024x1024",
          },
        ],
      },
      settings: { ...seed.settings, defaultImageModel: "factory-image" },
    };
    const { app } = await testbed(withImage);

    await expect(app.models.removeImageModel("factory-image")).rejects.toMatchObject({
      code: "image-model-factory-managed",
    });

    await app.models.updateImageModel("factory-image", { defaultQuality: "standard" });
    await expect(app.models.removeImageModel("factory-image")).rejects.toMatchObject({
      code: "image-model-factory-managed",
    });
  });

  it("删一条自建模型：文件里那一行也没有了", async () => {
    const { app, paths } = await testbed();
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
    await app.models.removeTextModel("mine");
    expect((await fileRows(paths)).textModels as unknown[]).toHaveLength(0);
    expect(listModels(app).map((row) => row.id)).toEqual(
      testSeed().models.textModels.map((row) => row.id),
    );
  });
});

describe("自建端点还被引用着就删不掉", () => {
  it("端点下还有文本模型：拒（endpoint-in-use），端点和模型都还在", async () => {
    const { app } = await testbed();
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

    await expect(app.models.removeEndpoint("ep")).rejects.toMatchObject({
      code: "endpoint-in-use",
      details: { entity: "endpoint", endpointId: "ep", models: ["mine"], imageModels: [] },
    });
    expect(listEndpoints(app).map((row) => row.id)).toContain("ep");
    expect(listModels(app).map((row) => row.id)).toContain("mine");
  });

  it("端点下还有图片模型：拒（endpoint-in-use），端点和模型都还在", async () => {
    const { app } = await testbed();
    await app.models.createEndpoint({
      id: "ep",
      name: "EP",
      apiKey: "",
      baseUrl: "http://127.0.0.1:1/v1",
      description: "",
    });
    await app.models.createImageModel({
      id: "pic",
      endpointId: "ep",
      modelName: "pic",
    });

    await expect(app.models.removeEndpoint("ep")).rejects.toMatchObject({
      code: "endpoint-in-use",
      details: { entity: "endpoint", endpointId: "ep", models: [], imageModels: ["pic"] },
    });
    expect(listEndpoints(app).map((row) => row.id)).toContain("ep");
    expect(listImageModels(app).map((row) => row.id)).toContain("pic");
  });

  it("它下面没有模型了：删得掉", async () => {
    const { app, paths } = await testbed();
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
    await app.models.removeTextModel("mine");

    await app.models.removeEndpoint("ep");
    expect(listEndpoints(app).map((row) => row.id)).not.toContain("ep");
    expect((await fileRows(paths)).endpoints as unknown[]).toHaveLength(0);
  });
});

describe("models.json 可注释；坏文件只拿出厂、写入拒且不覆盖", () => {
  it("带注释的 JSONC 能读，注释掉的行不在目录里", async () => {
    const root = await tempDir("agents-catalog-jsonc-");
    const paths = pathsUnder(root);
    await mkdir(paths.generationDir, { recursive: true });
    await writeFile(
      paths.modelsFile,
      '{\n  // 这条是自建的\n  "endpoints": [\n    { "id": "note-ep", "name": "Note", "apiKey": "", "baseUrl": "http://127.0.0.1:1/v1", "description": "" },\n  ],\n  "textModels": [\n    { "id": "note-model", "endpointId": "note-ep", "modelName": "m", "family": "chat-completions" },\n  ],\n  "imageModels": []\n}\n',
      "utf-8",
    );
    const errors: string[] = [];
    const warnings: string[] = [];
    const app = new App({
      without: ["sqlite-store", "file-blobs"],
      paths,
      seed: testSeed(),
      log: {
        info: (line) => warnings.push(line),
        warn: (line) => warnings.push(line),
        error: (line) => errors.push(line),
      },
    });
    app.use(new MemoryStorePlugin(new MemoryStore()));
    app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
    await app.start();
    opened.push({ root, app });
    expect(errors).toEqual([]);
    expect(app.models.textModels().map((row) => row.id)).toContain("note-model");
    expect(app.models.endpoints().map((row) => row.id)).toContain("note-ep");
  }, 30_000);

  it("语法坏：告警一次、目录只拿出厂、文件一个字节不改；写入返回 config-unreadable", async () => {
    const root = await tempDir("agents-catalog-broken-");
    const paths = pathsUnder(root);
    await mkdir(paths.generationDir, { recursive: true });
    const broken = '{\n  "endpoints": [ oops ],\n  "textModels": []\n}\n';
    await writeFile(paths.modelsFile, broken, "utf-8");
    const errors: string[] = [];
    const app = new App({
      without: ["sqlite-store", "file-blobs"],
      paths,
      seed: testSeed(),
      log: {
        info: () => undefined,
        warn: () => undefined,
        error: (line) => errors.push(line),
      },
    });
    app.use(new MemoryStorePlugin(new MemoryStore()));
    app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
    await app.start();
    opened.push({ root, app });

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(paths.modelsFile);
    expect(listModels(app).map((row) => row.id)).toEqual(
      testSeed().models.textModels.map((row) => row.id),
    );
    await expect(
      app.models.createEndpoint({
        id: "ep",
        name: "EP",
        apiKey: "",
        baseUrl: "http://127.0.0.1:1/v1",
        description: "",
      }),
    ).rejects.toMatchObject({ category: "invalid-params", code: "config-unreadable" });
    expect(await readFile(paths.modelsFile, "utf-8")).toBe(broken);
  }, 30_000);

  it("读不了（路径被目录占着）：告警、只拿出厂、写入拒且不覆盖", async () => {
    const root = await tempDir("agents-catalog-unreadable-");
    const paths = pathsUnder(root);
    await mkdir(paths.modelsFile, { recursive: true });
    const errors: string[] = [];
    const app = new App({
      without: ["sqlite-store", "file-blobs"],
      paths,
      seed: testSeed(),
      log: {
        info: () => undefined,
        warn: () => undefined,
        error: (line) => errors.push(line),
      },
    });
    app.use(new MemoryStorePlugin(new MemoryStore()));
    app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
    await app.start();
    opened.push({ root, app });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(paths.modelsFile);
    expect(listModels(app).map((row) => row.id)).toEqual(
      testSeed().models.textModels.map((row) => row.id),
    );
    await expect(
      app.models.createEndpoint({
        id: "ep",
        name: "EP",
        apiKey: "",
        baseUrl: "http://127.0.0.1:1/v1",
        description: "",
      }),
    ).rejects.toMatchObject({ code: "config-unreadable" });
    expect((await stat(paths.modelsFile)).isDirectory()).toBe(true);
  }, 30_000);
});
