import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { AgentNS } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { Fetch } from "../../app/ports.js";
import { GenerateImageTool } from "../../plugins/builtin-tools/GenerateImageTool.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import {
  pathsUnder,
  tempDir,
  testSeed,
  toolContext,
  until,
  seedCatalog,
} from "../../../test/bed.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../../plugins/definitions/index.js";
import { ConfigPlugin } from "../../plugins/config/index.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

const PNG2 = Buffer.concat([PNG, Buffer.from([0])]);

interface Recorded {
  readonly url: string;
  readonly body: string;
}

const SSE = [
  `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "假答复" } }] })}`,
  "",
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}`,
  "",
  "data: [DONE]",
  "",
  "",
].join("\n");

const DRAW = { prompt: "一张图", model: null, size: null, quality: null } as const;

const CONFIG = {
  version: 2,
  endpoints: [
    {
      id: "ep-a",
      name: "EP A",
      apiKey: "k",
      baseUrl: "http://a.test/v1",
      description: "",
      capabilities: { filesApi: true },
    },
    {
      id: "ep-b",
      name: "EP B",
      apiKey: "k",
      baseUrl: "http://b.test/v1",
      description: "",
      capabilities: { filesApi: true },
    },
    {
      id: "plain",
      name: "Plain",
      apiKey: "k",
      baseUrl: "http://plain.test/v1",
      description: "",
    },
  ],
  models: [
    {
      id: "m-a",
      endpointId: "ep-a",
      modelName: "m",
      vision: true,
      tools: false,
      family: "chat-completions",
    },
    {
      id: "m-b",
      endpointId: "ep-b",
      modelName: "m",
      vision: true,
      tools: false,
      family: "chat-completions",
    },
    {
      id: "m-plain",
      endpointId: "plain",
      modelName: "m",
      vision: true,
      tools: false,
      family: "chat-completions",
    },
  ],
  imageModels: [
    { id: "img-a", name: "Img A", endpointId: "ep-a", modelName: "img" },
    { id: "img-b", name: "Img B", endpointId: "ep-b", modelName: "img" },
    { id: "img-plain", name: "Img Plain", endpointId: "plain", modelName: "img" },
  ],
  defaultModel: "m-a",
  defaultImageModel: "img-a",
  defaultAgent: "default",
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

async function testbed(options: { readonly filesFail?: boolean } = {}): Promise<{
  readonly app: App;
  readonly cwd: string;
  readonly sent: Recorded[];
  readonly warns: string[];
}> {
  const root = await tempDir("agents-asset-upload-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.generationDir, { recursive: true });

  const sent: Recorded[] = [];
  let files = 0;
  const fetch: Fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    sent.push({ url, body: typeof init?.body === "string" ? init.body : "" });
    if (url.endsWith("/files")) {
      if (options.filesFail === true) {
        return new Response("nope", { status: 500, statusText: "Oops" });
      }
      files += 1;
      return new Response(JSON.stringify({ id: `file-${files}`, object: "file" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("/images/generations")) {
      return new Response(
        JSON.stringify({ created: 1, data: [{ b64_json: PNG.toString("base64") }] }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  const warns: string[] = [];
  const app = new App({
    paths,
    seed: testSeed(),
    fetch,
    log: {
      info: (line) => warns.push(line),
      warn: (line) => warns.push(line),
      error: (line) => warns.push(line),
    },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  seedCatalog(store, CONFIG);
  await app.start();
  opened.push({ root, app });
  return { app, cwd, sent, warns };
}

async function draw(
  app: App,
  cwd: string,
  imageModelId: string,
): Promise<AgentNS.AssetImageSection> {
  const blocks = (await new GenerateImageTool(app).call(
    { ...DRAW, model: imageModelId },
    toolContext({ cwd, sessionId: "s-gen" }),
  )) as readonly AgentNS.ContentBlock[];
  return blocks[0] as AgentNS.AssetImageSection;
}

async function send(
  app: App,
  cwd: string,
  sent: Recorded[],
  options: { readonly modelId: string; readonly assetId: string },
): Promise<string> {
  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({
    workspaceId: workspace.id,
    agentId: "default",
    modelId: options.modelId,
  });

  app.sessions.patch(row.id, { name: "上传那一半", nameSource: "user" });

  const live = await app.sessions.wake(row.id);
  live.agent.pauseInboxOutput();
  live.push({
    content: [
      { type: "text", text: "这张图里是什么" },
      { type: "image", assetId: options.assetId, mimeType: "image/png" },
    ],
  });
  await until(
    () =>
      app.store.sessionMessages
        .listBySession(row.id)
        .some((message) => message.role === "user" && typeof message.content !== "string"),
    "那条带着图的正文落进了库",
  );

  const landed = app.store.sessionMessages.listBySession(row.id).find((m) => m.role === "user");
  expect(JSON.stringify(landed?.content)).toContain(options.assetId);

  await app.sessions.closeAll();
  const chats = sent.filter((one) => one.url.endsWith("/chat/completions")).length;
  const woken = await app.sessions.wake(row.id);
  const ended = new Promise<void>((done) => woken.onTurnEnded(() => done()));
  await until(
    () => sent.filter((one) => one.url.endsWith("/chat/completions")).length > chats,
    "这一轮请求到了假端点那里",
  );
  await ended;
  return sent.filter((one) => one.url.endsWith("/chat/completions")).at(-1)!.body;
}

function uploadsTo(sent: readonly Recorded[], baseUrl: string): Recorded[] {
  return sent.filter((one) => one.url === `${baseUrl}/files`);
}

describe("上传在产生 assetId 的那一步，出网只查表", () => {
  it("真的同一步传：素材一落地 `/files` 已经被调过一次，库里 `fileIdOf` 有值", async () => {
    const { app, cwd, sent } = await testbed();

    const section = await draw(app, cwd, "img-a");
    const assetId = section.assetId;

    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(sent.map((one) => one.url)).toEqual([
      "http://a.test/v1/images/generations",
      "http://a.test/v1/files",
    ]);

    expect(app.assets.fileIdOf(assetId, "ep-a")).toBe("file-1");
    expect(app.store.assets.fileIdOf(assetId, "ep-a")).toBe("file-1");

    expect(app.assets.fileIdOf(assetId, "ep-b")).toBeUndefined();
    expect(app.store.assets.fileIdOf(assetId, "ep-b")).toBeUndefined();
  }, 30_000);

  it("真的复用：同一张图交给同一台端点两次，`/files` 只调一次，第二次请求体里是 `file_id` 块", async () => {
    const { app, cwd, sent } = await testbed();

    const first = await draw(app, cwd, "img-a");
    const second = await draw(app, cwd, "img-a");

    expect(second.assetId).toBe(first.assetId);

    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);

    const body = await send(app, cwd, sent, { modelId: "m-a", assetId: first.assetId });

    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(body).toContain('"file_id":"file-1"');
    expect(body).not.toContain("data:image/png;base64");
  }, 30_000);

  it("不支持就内联：端点不认 Files API → `/files` 零调用，请求体里是 base64", async () => {
    const { app, cwd, sent } = await testbed();

    const section = await draw(app, cwd, "img-plain");
    expect(sent.filter((one) => one.url.endsWith("/files"))).toEqual([]);
    expect(app.assets.fileIdOf(section.assetId, "plain")).toBeUndefined();

    const body = await send(app, cwd, sent, { modelId: "m-plain", assetId: section.assetId });
    expect(sent.filter((one) => one.url.endsWith("/files"))).toEqual([]);
    expect(body).toContain('"image_url"');
    expect(body).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(body).not.toContain('"file_id"');
  }, 30_000);

  it("换端点就内联：经 A 传的图发给 B，请求体是 base64，且没有替 B 补传", async () => {
    const { app, cwd, sent } = await testbed();

    const section = await draw(app, cwd, "img-a");
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(app.assets.fileIdOf(section.assetId, "ep-b")).toBeUndefined();

    const body = await send(app, cwd, sent, { modelId: "m-b", assetId: section.assetId });

    expect(uploadsTo(sent, "http://b.test/v1")).toEqual([]);
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(body).toContain('"image_url"');
    expect(body).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(body).not.toContain('"file_id"');

    expect(app.store.assets.fileIdOf(section.assetId, "ep-b")).toBeUndefined();
  }, 30_000);

  it("不给 `sessionId`：`asset.upload` 不传、不记，素材照样落地", async () => {
    const { app, sent } = await testbed();
    const uploaded = await app.assets.upload({
      base64: PNG.toString("base64"),
      mime: "image/png",
      name: "pasted.png",
    });

    expect(sent).toEqual([]);
    expect(app.assets.fileIdOf(uploaded.id, "ep-a")).toBeUndefined();
    expect(app.store.assets.fileIdOf(uploaded.id, "ep-a")).toBeUndefined();

    expect(app.assets.get(uploaded.id)?.name).toBe("pasted.png");
    expect(app.assets.bytesOf(uploaded.id)?.byteLength).toBe(PNG.byteLength);
  }, 30_000);

  it("给 `sessionId` 上传：素材一落地 `/files` 已经被调过一次，库里 `fileIdOf` 有值", async () => {
    const { app, cwd, sent } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({
      workspaceId: workspace.id,
      agentId: "default",
      modelId: "m-a",
    });

    const first = await app.assets.upload({
      base64: PNG.toString("base64"),
      mime: "image/png",
      name: "pasted.png",
      sessionId: row.id,
    });
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(app.assets.fileIdOf(first.id, "ep-a")).toBe("file-1");
    expect(app.store.assets.fileIdOf(first.id, "ep-a")).toBe("file-1");

    expect(uploadsTo(sent, "http://b.test/v1")).toEqual([]);
    expect(uploadsTo(sent, "http://plain.test/v1")).toEqual([]);

    await app.sessions.wake(row.id);
    const second = await app.assets.upload({
      base64: PNG2.toString("base64"),
      mime: "image/png",
      name: "pasted-2.png",
      sessionId: row.id,
    });
    expect(second.id).not.toBe(first.id);
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(2);
    expect(app.store.assets.fileIdOf(second.id, "ep-a")).toBe("file-2");
  }, 30_000);

  it("`sessionId` 认不出来：照旧落地，不传、不记", async () => {
    const { app, sent } = await testbed();
    const uploaded = await app.assets.upload({
      base64: PNG.toString("base64"),
      mime: "image/png",
      name: "pasted.png",
      sessionId: "no-such-session",
    });
    expect(sent).toEqual([]);
    expect(app.assets.fileIdOf(uploaded.id, "ep-a")).toBeUndefined();
    expect(app.assets.get(uploaded.id)?.name).toBe("pasted.png");
  }, 30_000);

  it("上传失败：素材照样落地、两处都不写、日志里点名", async () => {
    const { app, cwd, sent, warns } = await testbed({ filesFail: true });

    const section = await draw(app, cwd, "img-a");

    expect(sent.filter((one) => one.url.endsWith("/files")).length).toBe(1);

    expect(app.assets.fileIdOf(section.assetId, "ep-a")).toBeUndefined();
    expect(app.store.assets.fileIdOf(section.assetId, "ep-a")).toBeUndefined();
    expect(app.assets.get(section.assetId)).toBeDefined();
    expect(app.assets.bytesOf(section.assetId)?.byteLength).toBe(PNG.byteLength);

    expect(
      warns.filter((line) => line.includes(`Could not upload asset "${section.assetId}"`)),
    ).toEqual([
      `Could not upload asset "${section.assetId}" to "http://a.test/v1/files": ` +
        `Could not upload to "http://a.test/v1/files": the endpoint answered HTTP 500 Oops: nope`,
    ]);
  }, 30_000);
});
