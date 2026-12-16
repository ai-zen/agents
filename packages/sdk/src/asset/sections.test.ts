/**
 * 图片段上那三个本地格（`width` / `height` / `label`）：产出侧填得上、客户端交上来的留得住、
 * 出网那一份里一个都不出现。
 *
 * 判据为什么是这三条（`TRD.md` §13 的「人会做错、且错了没人发现」）：
 *
 * 1. **填得上**：一张图交进历史时尺寸与名字是知道的（素材行上就量着），不带着它们走，界面上那张图
 *    在到之前撑不开占位框、也少一行名字，而两边都不会报错。判据走 `view_image` 那条真路（真文件、
 *    真素材域、真工具），不是断言某个换算函数。
 * 2. **一个都不出去**（这一条最要紧）：它们是本机字段，出网那一份是方言按白名单现摆的新对象
 *    （`TRD.md` §7）。措辞成 `...block` 那样摊一下，这几格就跟着请求体出了网 —— 端点不回 400、
 *    用例也不会红，坏的是两件看不见的事：服务方那边多存了一份它用不上的东西，以及同一个资产的
 *    请求体不再逐字节相同（名字换一个、尺寸这次量得出下一次量不出），前缀缓存从那一格起全失效。
 *    判据是三个族各发一次真请求，把请求体里所有的键递归扫一遍。
 * 3. **留得住**：段是客户端交上来的（`session.push` 的正文），宿主在边界上过一道 schema 再落库。
 *    那一道要是把不认识的键削掉，上面两条就全白做 —— 客户端填的三格进不来，界面那一行永远是空的，
 *    而「削掉未知键」是 zod 对象的缺省行为，不写这条用例没有任何东西会提醒。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

import { Message } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import type { EndpointModel } from "../models/EndpointModel.js";
import { ViewImageTool } from "../plugins/builtin-tools/ViewImageTool.js";
import { sessionHandlers, sessionProcedures } from "../session/procedures.js";
import { pathsUnder, tempDir, testSeed, toolContext, seedCatalog } from "../../test/bed.js";

/** 起过的每一台：`afterEach` 逐个收干净（先停根再删目录，收尾那一步还要往数据根上写） */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

/** 一份配置：一条端点 + 一条视觉模型 + 全局默认（这一条用例不发真请求，地址指着一个没人听的地方） */
const CONFIG = {
  version: 2,
  endpoints: [{ id: "ep", name: "EP", apiKey: "k", baseUrl: "http://127.0.0.1:1/v1", description: "" }],
  models: [{ id: "m", endpointId: "ep", modelName: "m", vision: true, tools: false, family: "chat-completions" }],
};

/** 一份真台面：临时数据根、真根、真素材域、真定义（出厂那一条放行全部工具） */
async function testbed(): Promise<{ app: App; cwd: string }> {
  const root = await tempDir("agents-image-section-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => CONFIG, write: async () => {} },
    // 偏好那几格住在 `settings.json`（`TRD.md` §18.3）：两个默认项是设置
    settings: {
      read: async () => JSON.stringify({ defaultModel: "m", defaultAgent: "default" }),
      write: async () => {},
    },
    paths: pathsUnder(root),
    seed: testSeed(),
  });
  seedCatalog(app, CONFIG);
  await app.start();
  opened.push({ root, app });
  return { app, cwd };
}

/**
 * 一张真 PNG 的字节：`width × height`、8 位 RGB、全黑。
 *
 * 为什么要造一张真图而不是随手一截字节：这一条判的正是「尺寸是从这份字节里量出来的」，
 * 造不出真 PNG 就量不出来，而那与「量得出来但没填」是两件事。
 */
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

/** 一个对象里所有的键（递归往下走，数组也进）：出网那一份里「还有没有本地格」就靠它扫 */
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
    // 前提：交给方言的那一段确实带着那三格（先立住它，下面的「没有」才说明是放网那一步删的）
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
        // 这一台端点上还没有 `file_id`：走 base64 那一条（有 file_id 那一条另看下一趟）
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
      // 出网那一段确实在：图没有被换成一句话，字节也真的进去了（三个面各自摆法不同，
      // 只有那一串 base64 是同一个）
      expect(JSON.stringify(sent)).toContain(Buffer.from(pngBytes(3, 2)).toString("base64"));
    }
  }, 30_000);

  it("客户端交上来的留得住：session.push 的正文过完边界，那三格还在消息上", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    const session = await app.sessions.wake(row.id);
    // 输出闸关着：这一句压在队列里，跑不到模型那一步（这一条判的是「进得来、留得住」）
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
    // 过线那一刻的那一道：`session.push` 的入参按表上那份 schema 走一遍，再落到实现
    const input = sessionProcedures["session.push"].input.parse({ sessionId: row.id, content: asked });
    await sessionHandlers(app)["session.push"](input, { app });

    const landed = app.store.messages.listBySession(row.id).find((message) => message.role === "user");
    expect(landed?.content).toEqual(asked);
  }, 30_000);
});
