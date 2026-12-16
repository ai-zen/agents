/**
 * 上传落在**产生 assetId 的那一步**（`Assets.put`），出网那一刻只查表 —— 四条判据按这条规矩摆：
 *
 * 1. **真的同一步传**：假端点（把每一次请求的地址与正文记下来）产出一张图 → 素材一落地 `/files`
 *    就已经被调过一次，库里 `fileIdOf` 有值。判的是「上传与产生 assetId 是同一步」，不是「有一个
 *    上传函数在那儿」—— 把它挪到出网那一刻或者挪到唤醒那一趟，这一条当场红。
 * 2. **真的复用**：同一张图第二次交给同一台端点 → `/files` 只被调一次，出网那一条请求体里是
 *    `file` 块（`{ type: "file", file_id }`）。
 * 3. **不支持就内联**：端点不认 Files API（`capabilities.filesApi` 缺格 = `false`）→ `/files` 零调用，
 *    请求体里是 base64 的 `image_url`。
 * 4. **换端点就内联**：图是经 A 传的，发给 B（B 也认 Files API，但那一对没记过）→ B 那一次请求体
 *    是 base64，**不许**在出网时替它补传（`/files` 一个字节都不打给 B）。
 *
 * 为什么这一条比「哪个函数在不在」要紧（`TRD.md` §13 的「人会做错、且错了没人发现」）：出网那条路
 * 一直是通的（base64 那一支永远发得出去），所以一次悄悄长回来的补传、一次把上传挪到出网的决定
 * 都不会让任何东西报错 —— 端点照旧回话，只是每一轮请求体里都重发一遍整张图、或者每一次唤醒都多
 * 一趟上传。判据因此得是真请求：`/files` 打给了谁、打了几次，请求体里是 `file_id` 还是 base64。
 *
 * 台面是真的：真的 `App`、真的配置读盘（`config.json` 里三相端点各写着能力位）、真的会话唤醒
 * （`Sessions.wake` → 装回历史 → 放回队列 → 起跑）、真的 chat-completions 方言与素材出网钩子、
 * 真的图片工具（`generate_image`）。假的那一处只有出网本身（`app.fetch`，根上的那一格）：它按地址
 * 把每一次请求记下来，并替端点回一份对的话。
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { AgentNS } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import type { Fetch } from "../app/ports.js";
import type { ConfigFile } from "../config/Config.js";
import { GenerateImageTool } from "../plugins/builtin-tools/GenerateImageTool.js";
import { assetHandlers } from "./procedures.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, toolContext, until, seedCatalog } from "../../test/bed.js";

/** 一张真 1×1 PNG：这一条要的是「字节真的进了请求体」，用真图就不用为格式另写一份判据 */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

/** 另一份字节（尾巴上多一个零）：内容摘要不同 → 另一行素材，第二次上传才会真的再打一趟 `/files` */
const PNG2 = Buffer.concat([PNG, Buffer.from([0])]);

/** 假端点记下来的一次请求 */
interface Recorded {
  readonly url: string;
  readonly body: string;
}

/**
 * 假端点回的那条流：一句正文 + 收尾帧。与真端点同形（`ChatCompletionsModel.formatStream` 就按
 * 空行分事件、`data:` 行取载荷），所以这一趟走的是真的出网路径，只是没有人听。
 */
const SSE = [
  `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "假答复" } }] })}`,
  "",
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}`,
  "",
  "data: [DONE]",
  "",
  "",
].join("\n");

/** `generate_image` 点名的四格（这一把工具的入参全是必填，null 是「用默认那一格」） */
const DRAW = { prompt: "一张图", model: null, size: null, quality: null } as const;

/**
 * 盘上那一份配置：三条端点，两条认 Files API（A 与 B），一条不认（`plain` 连 `capabilities` 那
 * 一格都不写 —— 缺格就是 `false`，不是「先猜它认」）。
 *
 * A 与 B 是两台端点而不是同一台的两条路径：第四条判据要的正是一个「换了一台端点」的现场 ——
 * 图当初是传给 A 的，现在这一段会话的模型指着 B。
 */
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

/** 一次用例起过的那几台（`afterEach` 里收干净再删目录） */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

/**
 * 一份真台面：盘上那份配置 + 真的根 + 记请求的假出网 + 记日志那一格。
 *
 * 假出网按地址分成三件事：`/files` 回一个自增的 file id（并记下这一趟）、`/images/generations`
 * 回一张 b64 的图（与真端点同一形）、别的（`/chat/completions`）回一条 SSE 流。
 * `options.filesFail` 让 `/files` 回 500：那一条盯的是「上传没成不影响素材」。
 */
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
  await writeFile(paths.configFile, JSON.stringify(CONFIG, null, 2), "utf-8");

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

  const configFile: ConfigFile = {
    async read(): Promise<unknown> {
      return JSON.parse(await readFile(paths.configFile, "utf-8")) as unknown;
    },
    async write(document: unknown): Promise<void> {
      await writeFile(paths.configFile, JSON.stringify(document, null, 2), "utf-8");
    },
  };

  const warns: string[] = [];
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: configFile,
    paths,
    seed: testSeed(),
    fetch,
    log: {
      warn: (line) => warns.push(line),
      error: (line) => warns.push(line),
    },
  });
  seedCatalog(app, CONFIG);
  await app.start();
  opened.push({ root, app });
  return { app, cwd, sent, warns };
}

/** 用 `generate_image` 产出一张图（真的图片工具、真的图片模型、真的落域），交回它那一段 */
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

/**
 * 把这一段会话真叫醒、让那一句带图的话走一趟请求，交回这一趟打到 `/chat/completions` 的请求体。
 *
 * 一支流程：历史里那张图先落库、那一句还没被答过 → 停机 → 唤醒 → 话被取走 → 模型那一趟请求真的
 * 发出去。两趟唤醒不是多余的一步：历史里必须先有那张图、然后才是唤醒，顺序反过来这一条就什么都
 * 没在证（唤醒时那一段历史里根本没有素材）。
 */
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
  // 名字自己起：自动起名会在这一批之后另发一次请求，把「第几趟」搅乱
  app.sessions.patch(row.id, { name: "上传那一半", nameSource: "user" });

  // 输出闸关着投一句：账与排队行都落了，而这一轮跑不到模型那一步（要的只是「历史里有这张图」）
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
      app.store.messages
        .listBySession(row.id)
        .some((message) => message.role === "user" && typeof message.content !== "string"),
    "那一句带着图的正文落进了库",
  );
  // 前提：历史里那一条真的引用着这张素材（不立住它，下面那些判据就什么都没在证）
  const landed = app.store.messages.listBySession(row.id).find((m) => m.role === "user");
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

/** 打到 `/files` 的那些请求（按地址分成「哪一台端点」） */
function uploadsTo(sent: readonly Recorded[], baseUrl: string): Recorded[] {
  return sent.filter((one) => one.url === `${baseUrl}/files`);
}

describe("上传在产生 assetId 的那一步，出网只查表", () => {
  /**
   * 判据一：素材一落地 `/files` 就已经被调过一次。
   *
   * 判的是**同一步**：`await generate_image` 返回那一刻（还没发过任何一条请求体里带图的请求），
   * 上传那一趟已经发完了，库里那一格也已经写下。这一刻它只能是 `Assets.put` 做的。
   */
  it("真的同一步传：素材一落地 `/files` 已经被调过一次，库里 `fileIdOf` 有值", async () => {
    const { app, cwd, sent } = await testbed();

    const section = await draw(app, cwd, "img-a");
    const assetId = section.assetId;

    // ① `/files` 已经打过一次，而且打的是这台端点（画图那一趟 + 上传那一趟，一共两条请求）
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(sent.map((one) => one.url)).toEqual([
      "http://a.test/v1/images/generations",
      "http://a.test/v1/files",
    ]);

    // ② 两处都写着：内存那张表与库里那两格（出网只读内存，重启之后由唤醒载回来）
    expect(app.assets.fileIdOf(assetId, "ep-a")).toBe("file-1");
    expect(app.store.assets.fileIdOf(assetId, "ep-a")).toBe("file-1");

    // ③ 别的端点一条都没有：一台端点一份结论，不串台
    expect(app.assets.fileIdOf(assetId, "ep-b")).toBeUndefined();
    expect(app.store.assets.fileIdOf(assetId, "ep-b")).toBeUndefined();
  }, 30_000);

  /**
   * 判据二：同一张图第二次交给同一台端点 → `/files` 只被调一次，而且出网那一条请求体里是
   * `file` 块（查到就发 `file_id`，不重发整份字节）。
   *
   * 第二趟产出拿到的是同一行（按内容摘要去重），`fileIdOf(assetId, endpoint.id)` 已经有值 ——
   * 「同一对已有结论就跳过」判的正是这一步：不跳的话这里会是两次。
   */
  it("真的复用：同一张图交给同一台端点两次，`/files` 只调一次，第二次请求体里是 `file_id` 块", async () => {
    const { app, cwd, sent } = await testbed();

    const first = await draw(app, cwd, "img-a");
    const second = await draw(app, cwd, "img-a");
    // 同一份字节只有一行：第二次拿到的是同一个 assetId
    expect(second.assetId).toBe(first.assetId);
    // 两次产出只上传了一次
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);

    const body = await send(app, cwd, sent, { modelId: "m-a", assetId: first.assetId });
    // 出网那一刻只查表：既没有再传一次，也没有把整份字节重发一遍
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(body).toContain('"file_id":"file-1"');
    expect(body).not.toContain("data:image/png;base64");
  }, 30_000);

  /**
   * 判据三：端点不认 Files API（`capabilities.filesApi` 缺格 = `false`）→ `/files` 零调用，请求体
   * 里是 base64 的 `image_url`。
   *
   * 上半句与下半句一起判：少了「零调用」，一个永远什么都不传的实现也能过。
   */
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

  /**
   * 判据四：图是经 A 传的，发给 B（B 也认 Files API，但那一对没记过）→ 那一次请求体是 base64，
   * 而且**不许在出网时替它补传**（`/files` 一个字节都不打给 B）。
   *
   * 这一条与判据二合起来是「换端点就内联」的全文：省下来的那一趟只在「产出那一刻手上有端点 -
   * 而且那一对已经有结论」时成立，出网那一刻不替任何一对做决定。
   */
  it("换端点就内联：经 A 传的图发给 B，请求体是 base64，且没有替 B 补传", async () => {
    const { app, cwd, sent } = await testbed();

    const section = await draw(app, cwd, "img-a");
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(app.assets.fileIdOf(section.assetId, "ep-b")).toBeUndefined();

    const body = await send(app, cwd, sent, { modelId: "m-b", assetId: section.assetId });
    // B 那一台一个 `/files` 都没有（A 那一台还是那一次）
    expect(uploadsTo(sent, "http://b.test/v1")).toEqual([]);
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(body).toContain('"image_url"');
    expect(body).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(body).not.toContain('"file_id"');
    // 结论仍然只在 A 那一行：B 那一对没有被悄悄写上
    expect(app.store.assets.fileIdOf(section.assetId, "ep-b")).toBeUndefined();
  }, 30_000);

  /**
   * 判据三的另一半（PRD 那句「都不行才上传一次」里那个「都不行」）：**不给 `sessionId` 就是此刻不知道
   * 端点 → 不传、不记**，行为与那一格长出来之前一模一样。
   *
   * 同一份配置里 A 认 Files API，但不给 `sessionId` 就没有哪一台端点可说 —— 不许拿「配置里那一台」
   * 去猜（猜错的那一趟会把一份字节传到一个不相干的端点上）。图照旧落域，出网那一刻才按收到它的
   * 那一段会话的模型查表（查不到就内联 base64）。
   */
  it("不给 `sessionId`：`asset.upload` 不传、不记，素材照样落地", async () => {
    const { app, sent } = await testbed();
    const uploaded = await assetHandlers(app)["asset.upload"](
      { base64: PNG.toString("base64"), mime: "image/png", name: "pasted.png" },
      { app },
    );

    expect(sent).toEqual([]);
    expect(app.assets.fileIdOf(uploaded.asset.id, "ep-a")).toBeUndefined();
    expect(app.store.assets.fileIdOf(uploaded.asset.id, "ep-a")).toBeUndefined();
    // 素材本身不受影响：行与字节都在
    expect(app.assets.get(uploaded.asset.id)?.name).toBe("pasted.png");
    expect(app.assets.bytesOf(uploaded.asset.id)?.byteLength).toBe(PNG.byteLength);
  }, 30_000);

  /**
   * **给了 `sessionId` 就是按那一段的模型解出端点**（仓主 2026-12-15 定的：「能复用就复用」那一半
   * 也要在粘贴/上传这条路上成立）：素材一落地 `/files` 已经被调过一次，库里 `fileIdOf` 有值。
   *
   * 两档一起判，因为「按那一段的模型」有两条来路、判据只一处（`endpointOfSession`）：
   * ① 会话还没醒（只有行）→ 按行上的模型三级解析出那一台；② 醒着的 → 读它手上那台模型
   * （`agent.model`，与三个产出侧拿到的 `ctx.agent.model` 是同一格）。
   */
  it("给 `sessionId` 上传：素材一落地 `/files` 已经被调过一次，库里 `fileIdOf` 有值", async () => {
    const { app, cwd, sent } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({
      workspaceId: workspace.id,
      agentId: "default",
      modelId: "m-a",
    });

    // ① 还没醒：只有行，按那一段的模型解析出端点是 ep-a
    const first = await assetHandlers(app)["asset.upload"](
      {
        base64: PNG.toString("base64"),
        mime: "image/png",
        name: "pasted.png",
        sessionId: row.id,
      },
      { app },
    );
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(1);
    expect(app.assets.fileIdOf(first.asset.id, "ep-a")).toBe("file-1");
    expect(app.store.assets.fileIdOf(first.asset.id, "ep-a")).toBe("file-1");
    // 没给的那几家一台都没被碰过
    expect(uploadsTo(sent, "http://b.test/v1")).toEqual([]);
    expect(uploadsTo(sent, "http://plain.test/v1")).toEqual([]);

    // ② 醒着的那一段：读它手上那台模型（换个字节，不然同一份会按摘要去重回去）
    await app.sessions.wake(row.id);
    const second = await assetHandlers(app)["asset.upload"](
      {
        base64: PNG2.toString("base64"),
        mime: "image/png",
        name: "pasted-2.png",
        sessionId: row.id,
      },
      { app },
    );
    expect(second.asset.id).not.toBe(first.asset.id);
    expect(uploadsTo(sent, "http://a.test/v1").length).toBe(2);
    expect(app.store.assets.fileIdOf(second.asset.id, "ep-a")).toBe("file-2");
  }, 30_000);

  /**
   * `sessionId` 认不出来（这一段不在）也是不知道端点：不抛、不传、不记 —— 上传是优化，一个认不出的
   * id 不该让一次粘贴失败。
   */
  it("`sessionId` 认不出来：照旧落地，不传、不记", async () => {
    const { app, sent } = await testbed();
    const uploaded = await assetHandlers(app)["asset.upload"](
      {
        base64: PNG.toString("base64"),
        mime: "image/png",
        name: "pasted.png",
        sessionId: "no-such-session",
      },
      { app },
    );
    expect(sent).toEqual([]);
    expect(app.assets.fileIdOf(uploaded.asset.id, "ep-a")).toBeUndefined();
    expect(app.assets.get(uploaded.asset.id)?.name).toBe("pasted.png");
  }, 30_000);

  /**
   * 上传没成不影响素材（`Assets.put` 的第 4 步）：端点回了 500 → 素材照旧落地、两处都不写、日志里
   * 有一句点名的（哪一份、哪一台、为什么 —— 状态码在里面）。
   *
   * 这也是「失败就报失败、不重试」那一条：这里只打了一次 `/files`（打三次的话这一条会红）。
   */
  it("上传失败：素材照样落地、两处都不写、日志里点名", async () => {
    const { app, cwd, sent, warns } = await testbed({ filesFail: true });

    const section = await draw(app, cwd, "img-a");
    // 只打了一次：失败不重试
    expect(sent.filter((one) => one.url.endsWith("/files")).length).toBe(1);
    // 两处都不写（出网那一趟因此走内联），素材本身照旧在
    expect(app.assets.fileIdOf(section.assetId, "ep-a")).toBeUndefined();
    expect(app.store.assets.fileIdOf(section.assetId, "ep-a")).toBeUndefined();
    expect(app.assets.get(section.assetId)).toBeDefined();
    expect(app.assets.bytesOf(section.assetId)?.byteLength).toBe(PNG.byteLength);
    // 日志里一句点名的：哪一份、哪一台端点、端点回了什么
    expect(
      warns.filter((line) => line.includes(`Cannot upload asset "${section.assetId}"`)),
    ).toEqual([
      `Cannot upload asset "${section.assetId}" to "http://a.test/v1/files": ` +
        `传不进「http://a.test/v1/files」：端点回了 HTTP 500 Oops：nope`,
    ]);
  }, 30_000);
});
