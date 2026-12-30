import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { AgentNS } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { Fetch } from "../../app/ports.js";
import { GenerateImageTool } from "../builtin-tools/GenerateImageTool.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import {
  pathsUnder,
  tempDir,
  testSeed,
  toolContext,
  until,
  seedCatalog,
} from "../../../test/bed.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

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
      api_key: "k",
      base_url: "http://a.test/v1",
      description: "",
      capabilities: { files_api: true },
    },
    {
      id: "ep-b",
      name: "EP B",
      api_key: "k",
      base_url: "http://b.test/v1",
      description: "",
      capabilities: { files_api: true },
    },
    {
      id: "plain",
      name: "Plain",
      api_key: "k",
      base_url: "http://plain.test/v1",
      description: "",
    },
  ],
  text_models: [
    {
      id: "m-a",
      endpoint_id: "ep-a",
      model_name: "m",
      vision: true,
      tools: false,
      family: "chat-completions",
    },
    {
      id: "m-b",
      endpoint_id: "ep-b",
      model_name: "m",
      vision: true,
      tools: false,
      family: "chat-completions",
    },
    {
      id: "m-plain",
      endpoint_id: "plain",
      model_name: "m",
      vision: true,
      tools: false,
      family: "chat-completions",
    },
  ],
  image_models: [
    { id: "img-a", name: "Img A", endpoint_id: "ep-a", model_name: "img" },
    { id: "img-b", name: "Img B", endpoint_id: "ep-b", model_name: "img" },
    { id: "img-plain", name: "Img Plain", endpoint_id: "plain", model_name: "img" },
  ],
  default_model: "m-a",
  default_image_model: "img-a",
  default_agent: "default",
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
    without: ["sqlite-store", "file-blobs"],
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
  await seedCatalog(paths, CONFIG);
  await app.start();
  opened.push({ root, app });
  return { app, cwd, sent, warns };
}

async function draw(app: App, cwd: string, image_model_id: string): Promise<AgentNS.AssetSection> {
  const blocks = (await new GenerateImageTool(app).call(
    { ...DRAW, model: image_model_id },
    toolContext({ cwd, session_id: "s-gen" }),
  )) as readonly AgentNS.ContentBlock[];
  return blocks[0] as AgentNS.AssetSection;
}

async function send(
  app: App,
  cwd: string,
  sent: Recorded[],
  options: { readonly model_id: string; readonly asset_id: string },
): Promise<string> {
  const workspace = await app.workspaces.ensure(cwd);
  const row = await app.sessions.create({
    workspace_id: workspace.id,
    agent_id: "default",
    model_id: options.model_id,
  });

  await app.sessions.patch(row.id, { name: "上传那一半", name_source: "user" });

  const live = await app.sessions.wake(row.id);
  live.agent.pauseInboxOutput();
  await live.push({
    content: [
      { type: "text", text: "这张图里是什么" },
      { type: "asset", asset_id: options.asset_id, mime_type: "image/png" },
    ],
  });
  await until(
    async () =>
      (await app.store.sessionMessages.listBySession(row.id)).some(
        (message) => message.role === "user" && typeof message.content !== "string",
      ),
    "那条带着图的正文落进了库",
  );

  const landed = (await app.store.sessionMessages.listBySession(row.id)).find(
    (m) => m.role === "user",
  );
  expect(JSON.stringify(landed?.content)).toContain(options.asset_id);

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

function uploadsTo(sent: readonly Recorded[], base_url: string): Recorded[] {
  return sent.filter((one) => one.url === `${base_url}/files`);
}

describe("上传在产生 asset_id 的那一步，出网只查表", () => {
  it("真的同一步传：素材一落地 `/files` 已经被调过一次，库里 `fileIdOf` 有值", async () => {
    const { app, cwd, sent } = await testbed();

    const section = await draw(app, cwd, "img-a");
    const asset_id = section.asset_id;

    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(sent.map((one) => one.url)).toEqual([
      "http://a.test/v1/images/generations",
      "http://a.test/v1/files",
    ]);

    expect(await app.assets.fileIdOf(asset_id, "ep-a")).toBe("file-1");
    expect(await app.store.assets.fileIdOf(asset_id, "ep-a")).toBe("file-1");

    expect(await app.assets.fileIdOf(asset_id, "ep-b")).toBeUndefined();
    expect(await app.store.assets.fileIdOf(asset_id, "ep-b")).toBeUndefined();
  }, 30_000);

  it("真的复用：同一张图交给同一台端点两次，`/files` 只调一次，第二次请求体里是 `file_id` 块", async () => {
    const { app, cwd, sent } = await testbed();

    const first = await draw(app, cwd, "img-a");
    const second = await draw(app, cwd, "img-a");

    expect(second.asset_id).toBe(first.asset_id);

    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);

    const body = await send(app, cwd, sent, { model_id: "m-a", asset_id: first.asset_id });

    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(body).toContain('"file_id":"file-1"');
    expect(body).not.toContain("data:image/png;base64");
  }, 30_000);

  it("不支持就内联：端点不认 Files API → `/files` 零调用，请求体里是 base64", async () => {
    const { app, cwd, sent } = await testbed();

    const section = await draw(app, cwd, "img-plain");
    expect(sent.filter((one) => one.url.endsWith("/files"))).toEqual([]);
    expect(await app.assets.fileIdOf(section.asset_id, "plain")).toBeUndefined();

    const body = await send(app, cwd, sent, { model_id: "m-plain", asset_id: section.asset_id });
    expect(sent.filter((one) => one.url.endsWith("/files"))).toEqual([]);
    expect(body).toContain('"image_url"');
    expect(body).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(body).not.toContain('"file_id"');
  }, 30_000);

  it("换端点就内联：经 A 传的图发给 B，请求体是 base64，且没有替 B 补传", async () => {
    const { app, cwd, sent } = await testbed();

    const section = await draw(app, cwd, "img-a");
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(await app.assets.fileIdOf(section.asset_id, "ep-b")).toBeUndefined();

    const body = await send(app, cwd, sent, { model_id: "m-b", asset_id: section.asset_id });

    expect(uploadsTo(sent, "http://b.test/v1")).toEqual([]);
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(body).toContain('"image_url"');
    expect(body).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(body).not.toContain('"file_id"');

    expect(await app.store.assets.fileIdOf(section.asset_id, "ep-b")).toBeUndefined();
  }, 30_000);

  it("不给 `sessionId`：`asset.upload` 不传、不记，素材照样落地", async () => {
    const { app, sent } = await testbed();
    const uploaded = await app.assets.upload({
      base64: PNG.toString("base64"),
      mime: "image/png",
      name: "pasted.png",
    });

    expect(sent).toEqual([]);
    expect(await app.assets.fileIdOf(uploaded.id, "ep-a")).toBeUndefined();
    expect(await app.store.assets.fileIdOf(uploaded.id, "ep-a")).toBeUndefined();

    expect((await app.assets.get(uploaded.id))?.name).toBe("pasted.png");
    expect((await app.assets.bytesOf(uploaded.id))?.byteLength).toBe(PNG.byteLength);
  }, 30_000);

  it("给 `sessionId` 上传：素材一落地 `/files` 已经被调过一次，库里 `fileIdOf` 有值", async () => {
    const { app, cwd, sent } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({
      workspace_id: workspace.id,
      agent_id: "default",
      model_id: "m-a",
    });

    const first = await app.assets.upload({
      base64: PNG.toString("base64"),
      mime: "image/png",
      name: "pasted.png",
      session_id: row.id,
    });
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(await app.assets.fileIdOf(first.id, "ep-a")).toBe("file-1");
    expect(await app.store.assets.fileIdOf(first.id, "ep-a")).toBe("file-1");

    expect(uploadsTo(sent, "http://b.test/v1")).toEqual([]);
    expect(uploadsTo(sent, "http://plain.test/v1")).toEqual([]);

    await app.sessions.wake(row.id);
    const second = await app.assets.upload({
      base64: PNG2.toString("base64"),
      mime: "image/png",
      name: "pasted-2.png",
      session_id: row.id,
    });
    expect(second.id).not.toBe(first.id);
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(2);
    expect(await app.store.assets.fileIdOf(second.id, "ep-a")).toBe("file-2");
  }, 30_000);

  it("`sessionId` 认不出来：照旧落地，不传、不记", async () => {
    const { app, sent } = await testbed();
    const uploaded = await app.assets.upload({
      base64: PNG.toString("base64"),
      mime: "image/png",
      name: "pasted.png",
      session_id: "no-such-session",
    });
    expect(sent).toEqual([]);
    expect(await app.assets.fileIdOf(uploaded.id, "ep-a")).toBeUndefined();
    expect((await app.assets.get(uploaded.id))?.name).toBe("pasted.png");
  }, 30_000);

  it("上传失败：素材照样落地、两处都不写、日志里点名", async () => {
    const { app, cwd, sent, warns } = await testbed({ filesFail: true });

    const section = await draw(app, cwd, "img-a");

    expect(sent.filter((one) => one.url.endsWith("/files")).length).toBe(1);

    expect(await app.assets.fileIdOf(section.asset_id, "ep-a")).toBeUndefined();
    expect(await app.store.assets.fileIdOf(section.asset_id, "ep-a")).toBeUndefined();
    expect(await app.assets.get(section.asset_id)).toBeDefined();
    expect((await app.assets.bytesOf(section.asset_id))?.byteLength).toBe(PNG.byteLength);

    expect(
      warns.filter((line) => line.includes(`Could not upload asset "${section.asset_id}"`)),
    ).toEqual([
      `Could not upload asset "${section.asset_id}" to "http://a.test/v1/files": ` +
        `Could not upload to "http://a.test/v1/files": the endpoint answered HTTP 500 Oops: nope`,
    ]);
  }, 30_000);
});
