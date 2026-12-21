import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

import { Message } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { messageContentSchema } from "../session/updates.js";
import type { EndpointModel } from "../models/EndpointModel.js";
import { ViewImageTool } from "../../plugins/builtin-tools/ViewImageTool.js";
import {
  pathsUnder,
  tempDir,
  testSeed,
  toolContext,
  seedCatalog,
  writeSettings,
} from "../../../test/bed.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../../plugins/definitions/index.js";
import { ConfigPlugin } from "../../plugins/config/index.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

const CONFIG = {
  version: 2,
  endpoints: [
    { id: "ep", name: "EP", apiKey: "k", baseUrl: "http://127.0.0.1:1/v1", description: "" },
  ],
  models: [{ id: "m", endpointId: "ep", modelName: "m", vision: true, family: "chat-completions" }],
};

async function testbed(): Promise<{ app: App; cwd: string }> {
  const root = await tempDir("agents-image-section-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await writeSettings(paths, JSON.stringify({ defaultModel: "m", defaultAgent: "default" }));
  const app = new App({
    paths,
    seed: testSeed(),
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
  return { app, cwd };
}

function pngBytes(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

function keysDeep(value: unknown, found: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) keysDeep(item, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  for (const [key, item] of Object.entries(value)) {
    found.add(key);
    keysDeep(item, found);
  }
  return found;
}

describe("图片段上的那三个本地格", () => {
  it("产出侧填得上：view_image 交回的块带着张图的宽、高与文件名", async () => {
    const { app, cwd } = await testbed();
    await writeFile(join(cwd, "shot.png"), pngBytes(3, 2));

    const blocks = await new ViewImageTool(app).call(
      { path_or_url: "shot.png" },
      toolContext({ cwd }),
    );

    expect(Array.isArray(blocks)).toBe(true);
    expect(blocks).toEqual([
      {
        type: "image",
        assetId: expect.any(String),
        mimeType: "image/png",
        width: 3,
        height: 2,
        label: "shot.png",
      },
    ]);
  }, 30_000);

  it("出网那一份里一个都没有：三个族的请求体里既没有那三格，也没有素材 id", async () => {
    const { app, cwd } = await testbed();
    await writeFile(join(cwd, "shot.png"), pngBytes(3, 2));
    const blocks = (await new ViewImageTool(app).call(
      { path_or_url: "shot.png" },
      toolContext({ cwd }),
    )) as readonly AgentNS.ContentBlock[];
    const section = blocks[0] as AgentNS.AssetImageSection;

    expect(section.width).toBe(3);
    expect(section.label).toBe("shot.png");

    const request: ChatRequest = {
      params: {},
      messages: [Message.User([section])],
      tools: [],
    };

    for (const family of ["chat-completions", "openai-responses", "anthropic-messages"]) {
      let sent: unknown;
      const model = new MODEL_FAMILIES[family]!({
        id: "m",
        wireName: "m",
        declaration: { input: ["text", "image"], tools: false },
        baseUrl: "http://127.0.0.1:1/v1",
        apiKey: "k",
        endpointId: "ep",

        assets: {
          fileIdOf: () => undefined,
          contentOf: () => ({ bytes: pngBytes(3, 2), mimeType: "image/png" }),
        },
        fetch: async (_url, init) => {
          sent = JSON.parse(String(init?.body)) as unknown;
          return new Response("{}", { status: 200 });
        },
      }) as EndpointModel;
      await model.complete(request);

      const keys = keysDeep(sent);
      for (const local of ["width", "height", "label", "assetId", "mimeType", "index"]) {
        expect(keys.has(local), `family=${family} 的请求体里出现了本地格「${local}」`).toBe(false);
      }

      expect(JSON.stringify(sent)).toContain(Buffer.from(pngBytes(3, 2)).toString("base64"));
    }
  }, 30_000);

  it("客户端交上来的留得住：session.push 的正文过完边界，那三格还在消息上", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    const session = await app.sessions.wake(row.id);

    session.agent.pauseInboxOutput();

    const asked = [
      { type: "text", text: "这张图里是什么" },
      {
        type: "image",
        assetId: "asset-1",
        mimeType: "image/png",
        width: 1200,
        height: 800,
        label: "screenshot.png",
      },
    ];

    await app.sessions.pushInto(row.id, { content: messageContentSchema.parse(asked) });

    const landed = app.store.sessionMessages
      .listBySession(row.id)
      .find((message) => message.role === "user");
    expect(landed?.content).toEqual(asked);
  }, 30_000);
});
