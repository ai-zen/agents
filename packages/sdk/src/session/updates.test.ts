/**
 * `session.update` 上那三档状态（`running` / `pending` / `idle`）：一条真 ws、一台真宿主、一条真订阅。
 *
 * 判据为什么是这两条（`TRD.md` §13 的「人会做错、且错了没人发现」）：
 *
 * 1. **三档都得在同一条流上出现。** 少一档的那些写法都不会报错：订了这一段的人只看得到一声 `running`
 *    与一声 `idle`，中间那一段（还有输入没被取走）得自己拿排队条数折，而折法不同就把同一种情形画成
 *    两个样子。所以判据不是「`pending` 这一个值出现过」，是**整串状态逐格对**：`idle`（快照）→
 *    `pending`（投进来的那一句还没被取走）→ `running` → `idle`（本轮收尾）→ `pending`（队列里还压着一句）→
 *    `running` → `idle`。
 * 2. **“还有输入没被取走”那一格不靠批边界才能成立。** 输出闸一开始就关着、一趟都没跑过时投进来的
 *    那一句，内核的 `state` 也必须是 `pending`（`TRD.md` §11 那一句：`pending` 是「还有输入没被取走」）；
 *    开闸之后它被取走、跑完，那一格才回 `idle`。两个读数（流上一格、行上 `queued`）说的是同一件事，
 *    不靠谁替谁改口。
 *
 * 台面是真的：真 `App`、真 `Sessions`、真 ws（`listen`）、真客户端（`connectHostApi`，带着令牌）。
 * 只有模型是一台进程内的替身 —— 它能把一趟答复停在半路，于是「这一轮还在跑的时候投下一句」是
 * 用例摆出来的次序，不靠时序碰运气。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import { systemClock } from "../app/ports.js";
import { Credentials } from "../credential/Credentials.js";
import { coreHandlers, coreProcedures } from "../link/coreProcedures.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { listen, type Listening } from "../server/trpc.js";
import { wsServe } from "../server/ws.js";
import { connectHostApi, type ConnectedHostApi } from "../server-client/connectHostApi.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, until, seedCatalog } from "../../test/bed.js";

/** 这一条流上那一片状态去掉变体名之后的样子（`SessionUpdate` 上摘下来，别处不抄第二份） */
type StateUpdate = Extract<
  import("./updates.js").SessionUpdate,
  { sessionUpdate: "state_update" }
>;

/** 替身回的那句话：从头到尾只有这一句（这一条用例不看正文） */
const REPLY = "假答复";

/**
 * 用例这一侧拿捏那台替身的手柄。
 *
 * 模型是 `resolveModel` 按族名现造的，用例手里没有它的引用 —— 于是把「卡住 / 放行 / 几趟进来了」
 * 摆在模块级：一次装配只造一台，这条用例也只开一段会话，一格就够。
 */
const holding = {
  /** 下一趟请求停在答复之前，等 `release()` */
  holdNext: false,
  /** 几趟请求进来过：用例靠它确认「这一批真的开跑了」 */
  calls: 0,
  /** 卡着的那一趟要放行时叫它（没人卡着时是一句空话） */
  release: (): void => {},
};

/**
 * 一台进程内的模型：`holdNext` 立着的时候把答复停住，放行之后吐一句正文。
 *
 * 为什么要在模型这一侧停：`working → pending` 的那一格只在这种情况下出现 —— 一批跑完的那一刻
 * 队列里还压着下一句。要让那个次序由用例摆出来，就得让这一批停在半路，而停的地方只有模型。
 */
class HoldingModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "holding";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

  /**
   * 造它的那一格（`id` / `baseUrl` / 钥匙 / 声明）一格都不用：这一台不连网，正文由它自己给。
   * 收下它是因为 `resolveModel` 按族造模型时就是这么造的（`EndpointModelOptions`）。
   */
  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(_request: ChatRequest, init?: { onopen?: () => void }): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    holding.calls += 1;
    if (holding.holdNext) {
      holding.holdNext = false;
      await new Promise<void>((resolve) => {
        holding.release = resolve;
      });
      holding.release = () => {};
    }
    yield { content: REPLY };
  }

  // `run` 整段覆盖了，下面几格永远不会被调到 —— 交回一句说清的话，而不是空实现
  protected formatBody(): unknown {
    throw new Error("HoldingModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("HoldingModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("HoldingModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

/** 用例登记的那一族（`models[].family` 指到这里）：解析那一刻按名字查表造出来的就是上面那台 */
const HOLD_FAMILY = "test-holding";
MODEL_FAMILIES[HOLD_FAMILY] = HoldingModel;

/** 一份配置：一条端点 + 一条模型 + 全局默认，三级都指着上面那台替身 */
const HOLD_CONFIG = {
  version: 2,
  endpoints: [{ id: "holding", baseUrl: "http://127.0.0.1:1/v1", apiKey: "updates-test" }],
  models: [{ id: "holding", endpointId: "holding", modelName: "holding", family: HOLD_FAMILY }],
};

/** 这一份用例起过的那一台宿主与那一条客户端：`afterEach` 先收客户端（它握着 socket）再收宿主 */
const opened: {
  listing?: Listening;
  client?: ConnectedHostApi;
  root?: string;
}[] = [];

afterEach(async () => {
  holding.holdNext = false;
  holding.release();
  holding.calls = 0;
  for (const one of opened.splice(0)) {
    await one.client?.close();
    await one.listing?.close();
    if (one.root !== undefined) await rm(one.root, { recursive: true, force: true });
  }
});

/**
 * 起一台真宿主、连上它（带令牌）并开一段会话。
 *
 * 那一段会话的活物由 `session.wake` 唤醒，此后等着投递 —— 投一句才跑一批。
 */
async function hostWithSession(): Promise<{
  readonly api: ConnectedHostApi["api"];
  readonly sessionId: string;
}> {
  const root = await tempDir("agents-state-stream-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  // 一条放行全部工具的助手定义：不写它，建行落的是占位 id，装配按 `DENY_ALL` 走
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "State stream testbed",
      messages: [{ role: "system", content: "You are the state stream testbed assistant." }],
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
        subagents: { allow: [] },
      },
    }),
    "utf-8",
  );

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    // 配置读写口交的是这一份：模型按 `family` 造出来的就是上面那台替身（根上没有第二个口子）
    config: { read: async () => HOLD_CONFIG, write: async () => {} },
    // 偏好那几格住在 `settings.json`（`TRD.md` §18.3）：全局默认模型是设置，不是端点/模型那一份里的
    settings: { read: async () => JSON.stringify({ defaultModel: "holding" }), write: async () => {} },
    paths,
    seed: testSeed(),
    // 这一台真要起一条 ws：`listen` 只问根上这一格，不认识 `WebSocketServer`
    serve: wsServe(),
    // 用例输出里不要那几行「listening on ...」与业务日志
    log: { warn: () => undefined, error: () => undefined },
  });
  seedCatalog(app, HOLD_CONFIG);
  // 配置与定义要读进来：模型走三级解析（前两级都在这一份配置里）。不调 `App.start()` ——
  // 那一趟会顺着出厂清单把上面刚写好的定义重写一遍
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();

  const credentials = new Credentials({ store: new MemoryStore(), clock: systemClock });
  const { token } = credentials.create("state-stream");
  // 这一台宿主上的凭证域换成上面这一份：闸问的就是它（`App` 自己那一份没有造过任何一串）
  (app as unknown as { credentials: Credentials }).credentials = credentials;

  const listing = await listen({
    app,
    host: "127.0.0.1",
    port: 0,
    procedures: coreProcedures,
    handlers: coreHandlers(app),
    discoveryFile: join(root, "host.json"),
    version: "0.0.0-test",
    dataRoot: root,
  });

  const client = await connectHostApi(listing.url, { token });
  opened.push({ listing, client, root });

  const ensured = await client.api["workspace.ensure"].mutate({ cwd });
  const created = await client.api["session.create"].mutate({
    workspaceId: ensured.workspace.id,
  });
  const sessionId = created.session.id;
  await client.api["session.wake"].mutate({ sessionId });

  return { api: client.api, sessionId };
}

/** 挂一条 `session.update`，把收到的每一片攒在里面（`frames` 是这一条用例读的那一份） */
async function watch(
  api: ConnectedHostApi["api"],
  sessionId: string,
): Promise<{ readonly updates: StateUpdate[] }> {
  const updates: StateUpdate[] = [];
  await api["session.update"].subscribe({ sessionId }, (frame) => {
    if (frame.update.sessionUpdate === "state_update") updates.push(frame.update);
  });
  return { updates };
}

/** 这一条流上出现过的那些状态，按先后 */
function statesOf(updates: readonly StateUpdate[]): string[] {
  return updates.map((update) => update.state);
}

describe("session.update 上那三档状态", () => {
  it("三档都在同一条流上：idle 快照 → pending → running → idle 收尾 → pending → running → idle", async () => {
    const { api, sessionId } = await hostWithSession();
    const { updates } = await watch(api, sessionId);

    // 快照：这一段还没跑过任何一批
    await until(() => updates.length > 0, "the snapshot frame");
    expect(statesOf(updates)).toEqual(["idle"]);

    // 第一句：这一批开跑，模型那边把它停住 —— 于是这一批「还在跑」的时候能再投一句
    holding.holdNext = true;
    await api["session.push"].mutate({ sessionId, content: "第一句" });
    await until(() => holding.calls >= 1 && statesOf(updates).includes("running"), "这一批开跑");

    // 这一句排在队列里：此刻还在跑，所以它不改变那一片状态
    await api["session.push"].mutate({ sessionId, content: "第二句" });

    // 放行：这一批收尾时队列里还压着一句，于是那一格先落到 pending，再开下一批
    holding.release();
    await until(
      () => updates.filter((update) => update.state === "idle").length >= 3,
      "两批都收尾",
    );

    // 开头的 `pending` 是投进来的那一句：它还没被取走，内核那一格就先落到 pending，下一拍取件才摋
    // 成 `working`（`TRD.md` §11：状态是循环位置的派生）
    expect(statesOf(updates)).toEqual([
      "idle",
      "pending",
      "running",
      "idle",
      "pending",
      "running",
      "idle",
    ]);
    // 收尾那两片带着本轮为什么停下（快照那一片不带，它是当时那一格，不是一段的尾）
    const idles = updates.filter((update) => update.state === "idle");
    expect(idles[0]?.stopReason).toBeUndefined();
    expect(idles[1]?.stopReason).toBe("end_turn");
    expect(idles[2]?.stopReason).toBe("end_turn");
  }, 30_000);

  it("输出闸一开始就关着：队列里压着一条 → pending；开闸跑完 → idle", async () => {
    const { api, sessionId } = await hostWithSession();

    // 闸先关，再投 —— 这一句因此不会被取走（一趟都没有跑过）
    await api["session.gates"].mutate({ sessionId, outputPaused: true });
    await api["session.push"].mutate({ sessionId, content: "压着的那一句" });

    const { updates } = await watch(api, sessionId);
    await until(() => updates.length > 0, "the snapshot frame");

    // 流上那一格：队列里压着一句没被取走，所以是 pending —— 「一趟都没跑过」不改这一格，
    // 因为这一格说的是「还有输入没被取走」（`TRD.md` §11），不是「上一批什么时候跑的」
    expect(statesOf(updates)).toEqual(["pending"]);
    // 行上那两格说的是同一件事：排队一条、闸关着、状态 pending
    const openedSession = await api["session.open"].query({ sessionId });
    expect(openedSession.session.queued).toBe(1);
    expect(openedSession.session.outputPaused).toBe(true);
    expect(openedSession.session.state).toBe("pending");

    // 没有哪一批开跑过（闸关着），也没有新的状态片来改口
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(holding.calls).toBe(0);
    expect(statesOf(updates)).toEqual(["pending"]);

    // 开闸：压着那一句被取走、跑完，这一格才回 idle
    await api["session.continue"].mutate({ sessionId });
    await until(() => statesOf(updates).includes("idle"), "开闸之后那一轮跑完");
    expect(statesOf(updates)).toEqual(["pending", "running", "idle"]);
    expect(holding.calls).toBe(1);
    const settled = await api["session.open"].query({ sessionId });
    expect(settled.session.queued).toBe(0);
    expect(settled.session.state).toBe("idle");
  }, 30_000);
});
