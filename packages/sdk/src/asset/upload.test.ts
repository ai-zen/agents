/**
 * 唤醒那一轮**不补传**：盘上那份配置里就算还留着 `capabilities.filesApi: true`（v4 之前写下的一格），
 * 也不会有任何一个请求打到 `/files`；而图照常发得出去 —— 请求体里是 base64 的 `image_url` 那一支。
 *
 * 为什么这一条比「删掉了哪几处代码」更要紧（`TRD.md` §13 的「人会做错、且错了没人发现」）：`§7` 的
 * 裁定是「不补传、不判断端点认不认 Files API、也没有降级路径」。删掉那一路之后，一条悄悄长回来的
 * 补传不会有任何东西报错 —— 出网仍然成功（base64 那条路一直在），端点照样回话，只是每一段会话
 * 唤醒时多了一趟上传。所以判据不能是「那个函数还在不在」，得是**这一轮真的一个 `/files` 请求都没有**，
 * 而且**图照常发出去**（少了后半句，“不发请求”用“什么都不发”也能满足）。
 *
 * 台面是真的：真的 `App`、真的配置读盘（`config.json` 写着一格 `capabilities`）、真的会话唤醒
 * （`Sessions.wake` → 装回历史 → 放回队列 → 起跑）、真的 chat-completions 方言与素材出网钩子。
 * 假的那一处是出网本身（`app.fetch`，根上的那一格）：它把每一次请求的地址与正文记下来。
 *
 * 两趟唤醒不是多余的一步：`§7` 的「写入口两处」里，唤醒那一处补的正是**历史里引用到的**素材，
 * 所以历史里必须先有那张图、然后才是唤醒 —— 顺序反过来，这一条用例就什么都没在证。
 *
 * 这里从不发真请求、不连网、不碰用户自己的数据根，也不判「端点认不认 Files API」（那件事 v4 不判）。
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import type { Fetch } from "../app/ports.js";
import type { ConfigFile } from "../config/Config.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, until } from "../../test/bed.js";

/** 一张真 1×1 PNG：这一条要的是「字节真的进了请求体」，用真图就不用为格式另写一份判据 */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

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

/** 一次用例起过的那几台（`afterEach` 里收干净再删目录） */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

/**
 * 盘上那一份配置，写的是**老形状**：出厂清单里那个 `capabilities` 格还在（只有 deepseek 打过 `true`，
 * 这里抄的就是那一格）。今天它不再有任何读者，写在这里正是为了证明「留着也不会有人照它办事」。
 */
const OLD_CONFIG = {
  version: 2,
  endpoints: [
    {
      id: "ep",
      name: "EP",
      apiKey: "k",
      baseUrl: "http://endpoint.test/v1",
      description: "",
      capabilities: { filesApi: true },
    },
  ],
  models: [
    {
      id: "m",
      endpointId: "ep",
      modelName: "m",
      vision: true,
      tools: false,
      family: "chat-completions",
    },
  ],
  defaultModel: "m",
  defaultAgent: "default",
};

/** 一份真台面：盘上那份老配置 + 真的根 + 记请求的假出网 + 记日志那一格 */
async function testbed(extra: Readonly<Record<string, unknown>> = {}): Promise<{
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
  // `extra` 盖到第一条端点上：用例自己造多出来的那几个键（老配置里的 `capabilities`，以及别的）
  const document = {
    ...OLD_CONFIG,
    endpoints: [{ ...OLD_CONFIG.endpoints[0]!, ...extra }],
  };
  await writeFile(paths.configFile, JSON.stringify(document, null, 2), "utf-8");

  const sent: Recorded[] = [];
  const fetch: Fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    sent.push({ url, body: typeof init?.body === "string" ? init.body : "" });
    return new Response(SSE, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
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
  await app.start();
  opened.push({ root, app });
  return { app, cwd, sent, warns };
}

describe("唤醒那一轮不补传，图照常发出去", () => {
  /**
   * 一支流程：历史里那张图先落库、那一句还没被答过 → 停机 → 唤醒（老代码就是在这里补传的）→
   * 话被取走、模型那一趟请求真的发出去 → 两件事一起判：没有 `/files`，图在请求体里。
   */
  it("盘上有 `capabilities.filesApi: true` 的老配置：一个 `/files` 请求都没有，`image_url` 里是 base64", async () => {
    const { app, cwd, sent } = await testbed();

    // ① 素材与一句带图的话：图先存在素材域里，那句话的正文引用它
    const asset = app.assets.put(PNG, { mime: "image/png", name: "shot.png" });
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    // 名字自己起：自动起名会在这一批之后另发一次请求，把「第几趟」搅乱
    app.sessions.patch(row.id, { name: "不补传", nameSource: "user" });

    // ② 输出闸关着投一句：账与排队行都落了，而这一轮跑不到模型那一步（要的只是「历史里有这张图」）
    const live = await app.sessions.wake(row.id);
    live.agent.pauseInboxOutput();
    live.push({
      content: [
        { type: "text", text: "这张图里是什么" },
        { type: "image", assetId: asset.id, mimeType: "image/png" },
      ],
    });
    await until(
      () =>
        app.store.messages
          .listBySession(row.id)
          .some((message) => message.role === "user" && typeof message.content !== "string"),
      "那一句带着图的正文落进了库",
    );
    // 前提：历史里那一条真的引用着这张素材（不立住它，下面「没有上传」就什么都没在证）
    const landed = app.store.messages.listBySession(row.id).find((m) => m.role === "user");
    expect(JSON.stringify(landed?.content)).toContain(asset.id);

    // ③ 停机（排队区一条不删）→ 唤醒。老代码的补传正是在这一次唤醒里发生的
    await app.sessions.closeAll();
    expect(app.store.inbox.listBySession(row.id).length).toBe(1);
    const woken = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => woken.onTurnEnded(() => done()));
    await until(() => sent.length > 0, "那一轮请求到了假端点那里");
    await ended;

    // ④ 判据之一：这一轮一个 `/files` 请求都没有（同一条也没有别的地址）
    expect(sent.filter((one) => one.url.includes("/files"))).toEqual([]);
    expect(sent.map((one) => one.url)).toEqual([
      `${OLD_CONFIG.endpoints[0]!.baseUrl}/chat/completions`,
    ]);

    // ⑤ 判据之二：图照常发出去 —— 请求体里是 base64 的 `image_url` 那一支，不是 `file` 块
    const body = sent.at(-1)!.body;
    expect(body).toContain('"image_url"');
    expect(body).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(body).not.toContain('"file_id"');

    // ⑥ 那一格也还是空的：没有任何一处往里写过（`§4.3` 那两格留着，读口照旧问它）
    expect(app.assets.fileIdOf(asset.id, "ep")).toBeUndefined();
    expect(app.store.assets.fileIdOf(asset.id, "ep")).toBeUndefined();
  }, 30_000);

  /**
   * 老配置里多出来的 `capabilities` 一格：配置域只挑它认得的那几格（`readEndpoint`），多出来的不进
   * 运行期 —— 于是端点那一格上没有能力位可读，也没有谁会去读它；**但也不静默**：那一格被丢掉时记
   * 一行，点名是哪一条端点、哪一个键（`TRD.md §4.3` 末句那份口径：未知格丢掉并记一句）。
   * 盘上那份文档一字不改：这一层不替人删掉自己写下的键。
   */
  it("老配置里那一格：读不进运行期，但日志里点名了它", async () => {
    const { app, warns } = await testbed();
    const endpoint = app.config.endpoint("ep");
    expect(endpoint).toBeDefined();
    expect(Object.keys(endpoint ?? {})).not.toContain("capabilities");
    // 那一行点名了哪一条端点、哪一格（不是一句「有一个未知格」）
    expect(warns).toContain(
      'Cannot read endpoints[0].capabilities of "ep": unknown field, ignored',
    );
    // 读口交回的是整份文档原样（`Config.read()` 的判据：写的人要看见自己写下的那一份）
    expect(JSON.stringify(app.config.read())).toContain('"capabilities"');
  }, 30_000);

  /**
   * 未知格不是只有 `capabilities` 那一格：`readEndpoint` 挑不出认得的键，每一格各记一行；
   * 认得的那几格（`id` / `name` / `apiKey` / `baseUrl` / `description`）一行都不记。
   * 这一条盯的是「一个键一张表」：把 `capabilities` 写死成特例的话，下一个被人手写进去的键就是静默的。
   */
  it("认不出的键都记一行，认得的键一行不记", async () => {
    const { app, warns } = await testbed({
      capabilities: { filesApi: true },
      region: "cn",
      custom: true,
    });
    expect(app.config.endpoint("ep")?.baseUrl).toBe(OLD_CONFIG.endpoints[0]!.baseUrl);
    const unknown = warns
      .filter((line) => line.includes("unknown field, ignored"))
      .map((line) => line.replace(/^Cannot read endpoints\[0\]\./, "").split(" of ")[0]);
    expect(unknown).toEqual(["capabilities", "region", "custom"]);
  }, 30_000);
});
