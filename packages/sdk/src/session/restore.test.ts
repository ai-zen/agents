/**
 * 停机重开之后，那一句「还没被答过」的输入仍然拿到回执 —— 判据不是时刻先后。
 *
 * 为什么是这一条（`TRD.md` §13 的「人会做错、且错了没人发现」）：装载时要从排队账上划掉「已经
 * 答过」的那几行（`Session.restore` 的 `answeredAlready`），划错一条的后果是**静默丢话** —— 用户
 * 压在队列里那一句重启之后没了，而库里每一条看着都正常，没有任何地方会报错。
 *
 * 判据怎么猜都会错一次，而且错得刚好是那一次：
 * - 位置法（「往下看第一条是 user 就没答、是 assistant 就答了」）在被中断过的库序上错；
 * - 时刻法（`assistant.createdAt >= user.createdAt` 就算答过）在两件事先后颠倒时错：一轮还在写、
 *   下一句先落了库，答案的时刻就比那一句晚 —— 那一次会把**没答过**的那一句判成已答、划掉。
 *
 * 这一条用例把那个次序**摆出来**（不是等它碰运气）：`innerLoopStart` 那一档中间件卡在造占位之前
 * （内核的次序是「钩子放行 → 才造 assistant 占位」），于是第二句那一轮已经在跑、而占位还没造出来
 * 的那一瞬，正是「第三句的账先落地、占位的时刻比它晚」那个现场。然后停机（`closeAll()`：中止在途、
 * 排队区一条不删），再唤醒，断言**第三句仍然拿到回执**。
 *
 * 两支都要绿：卡住占位的那一支（占位晚于第三句）与不卡的那一支（占位早于第三句）。前者是把已经
 * 红过的那一次固定下来，后者是「同一件事没有反过来被这个判据误伤」。
 *
 * 台面是真的 `App`（真的 `Sessions`、真的 `Session`、真的 `restore()`、真的停机与唤醒），只有模型是
 * 一台进程内的替身：它能把一趟答复停在半路（于是「这一轮还在跑的时候投下一句」是摆出来的次序），
 * 并把它收到的每一趟请求的正文记下来（回执就是「请求体里有这一句」）。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import type { MessageRow } from "../store/Store.js";
import { pathsUnder, tempDir, testSeed, until } from "../../test/bed.js";

/** 替身回的那句话：从头到尾只有这一句（这一条用例不看正文，只看「有没有人回」） */
const REPLY = "假答复";

/**
 * 用例这一侧拿捏那台替身的手柄（与 `updates.test.ts` 同一手：模型由 `resolveModel` 按族名现造，
 * 用例手里没有它的引用）。
 */
const holding = {
  /** 下一趟请求停在答复之前，等 `release()` */
  holdNext: false,
  /** 几趟请求进来过 */
  calls: 0,
  /** 每一趟请求体里那几句人话（按请求次序）：回执就是「这一句在里面」 */
  asked: [] as string[][],
  /** 卡着的那一趟要放行时叫它（没人卡着时是一句空话） */
  release: (): void => {},
};

/** 一台进程内的模型：`holdNext` 立着的时候把答复停住，放行之后吐一句正文 */
class HoldingModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "holding";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(request: ChatRequest, init?: { signal?: AbortSignal; onopen?: () => void }): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    holding.calls += 1;
    holding.asked.push(
      request.messages
        .filter((message) => message.role === "user")
        .map((message) => (typeof message.content === "string" ? message.content : "")),
    );
    if (holding.holdNext) {
      holding.holdNext = false;
      // 与真端点上那一条同一件事：这一趟停在半路，**中止了也会立刻结束**（端点那边是连接被
      // 掐掉，这里就是那个信号）。不响应中止的话，停机就收不了尾，那一轮永远没有收场
      await new Promise<void>((resolve, reject) => {
        holding.release = resolve;
        init?.signal?.addEventListener("abort", () => reject(new Error("这一趟被中止了")), {
          once: true,
        });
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

/** 用例登记的那一族（`models[].family` 指到这里） */
const HOLD_FAMILY = "test-holding-restore";
MODEL_FAMILIES[HOLD_FAMILY] = HoldingModel;

/** 一份配置：一条端点 + 一条模型 + 全局默认，三级都指着上面那台替身 */
const HOLD_CONFIG = {
  version: 2,
  endpoints: [{ id: "holding", baseUrl: "http://127.0.0.1:1/v1", apiKey: "restore-test" }],
  models: [{ id: "holding", endpointId: "holding", modelName: "holding", family: HOLD_FAMILY }],
  defaultModel: "holding",
};

/** 这一份用例起过的那几台：`afterEach` 逐个收会话、删临时目录 */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  holding.holdNext = false;
  holding.release();
  holding.calls = 0;
  holding.asked = [];
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

/** 一份台面：临时数据根（含一条定义）+ 真装配起来的根 */
async function testbed(): Promise<{ readonly app: App; readonly cwd: string }> {
  const root = await tempDir("agents-restore-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Restore testbed",
      messages: [{ role: "system", content: "You are the restore testbed assistant." }],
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
    config: { read: async () => HOLD_CONFIG, write: async () => {} },
    paths,
    seed: testSeed(),
    log: { warn: () => undefined, error: () => undefined },
  });
  await app.config.reload();
  await app.definitions.load();
  opened.push({ root, app });
  return { app, cwd };
}

/**
 * 卡住 assistant 占位的造出：`innerLoopStart` 那一档中间件跑在占位之前（内核的次序是
 * 「钩子放行 → `allowed()` 才 `new Message`」），于是 `entered` 一立，就是「这一批已经在跑、
 * 占位还没有」那一瞬。
 */
const gate = {
  armed: false,
  entered: false,
  release: (): void => {},
};

/** 这一段此刻在库里的那几行（按序） */
function rowsOf(app: App, sessionId: string): MessageRow[] {
  return app.store.messages.listBySession(sessionId);
}

/** 一条消息的正文（这些消息都是纯文本：替身只吐一句话） */
function textOf(row: AgentNS.Message | undefined): string {
  return typeof row?.content === "string" ? row.content : "";
}

/**
 * 一支流程：说第一句 → 第二句那一轮被端点卡住 → 第三句压在队列里 → 停机 → 唤醒 → 第三句要被答。
 *
 * `latePlaceholder` 立着时把第二句那一轮的 assistant 占位推到第三句落库之后（那一次就是红过的
 * 那一次）；不立着时占位在第三句之前就造出来了（反过来那一支）。
 */
async function sentenceStillGetsAnswered(latePlaceholder: boolean): Promise<void> {
  const { app, cwd } = await testbed();
  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  // 名字自己起：自动起名会在这一批跑完之后另发一次请求，把「第几趟」搅乱
  app.sessions.patch(row.id, { name: "重启之后那句还要被答", nameSource: "user" });

  // 卡住占位的造出：这一档中间件跑在 `new Message` 之前（内核的次序：钩子放行 → 才造占位）
  app.pipelines.use("innerLoopStart", async (_input, next) => {
    if (gate.armed) {
      gate.armed = false;
      gate.entered = true;
      await new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      gate.release = () => {};
    }
    return next();
  });

  const live = await app.sessions.wake(row.id);

  // 第一句：正常跑完（先把「这一段是活的、模型能被叫到」钉住）
  const firstEnded = new Promise<void>((done) => live.onTurnEnded(() => done()));
  live.push({ content: "重启段第一句" });
  await firstEnded;
  expect(holding.calls).toBe(1);

  // 第二句：端点把这一轮卡住 —— 它「还在跑」的时候才有第三句压在队列里这回事
  holding.holdNext = true;
  if (latePlaceholder) {
    gate.armed = true;
    gate.entered = false;
  }
  const second = live.push({ content: "重启段第二句" });
  await (latePlaceholder
    ? // 这一批已经开跑（取件完、状态已经是 working），而占位还没造出来
      until(() => gate.entered, "第二句那一批进到 innerLoopStart 那一档钩子")
    : until(() => holding.calls === 2, "第二句那一轮请求到了模型那里"));

  // 第三句落库的这一刻，第二句那一轮的占位在不在记忆里：两支的分界就是这一格（不是时刻先后）
  const assistantsAtThirdPush = live.agent.messages.filter(
    (message) => message.role === "assistant",
  ).length;
  const third = live.push({ content: "重启段第三句" });
  if (latePlaceholder) gate.release();
  await until(() => holding.calls === 2, "第二句那一轮请求到了模型那里");

  // 停机：中止在途（那一轮落成一条 abort）、排队区一条不删（那几句下次打开还要接着等）
  await app.sessions.closeAll();

  const afterStop = rowsOf(app, row.id);
  const abortRow = afterStop.filter((message) => message.role === "assistant").at(-1);
  const stoppedThird = afterStop.find((message) => message.id === third.messageId);
  expect(abortRow).toBeDefined();
  expect(stoppedThird).toBeDefined();
  // 两支的分界：第三句落库那一刻，占位是已经造出来了（2 条 assistant：第一句那句回话 + 第二句那一轮的
  // 占位）还是还没造（只有 1 条回话）。占位晚的那一支就是红过的那一次
  expect(assistantsAtThirdPush).toBe(latePlaceholder ? 1 : 2);
  // 停机那一刻在途那一轮落成的那一条：它答的是第二句（不是第三句），而它落库的时刻比第三句晚
  expect(abortRow?.status).toBe("abort");
  expect(abortRow?.answers).toEqual([second.messageId]);

  // 唤醒：装回历史、把还欠一轮的那几句放回队列，然后自己开跑
  const callsBeforeWake = holding.calls;
  const woken = await app.sessions.wake(row.id);
  const ended = new Promise<void>((done) => woken.onTurnEnded(() => done()));
  await until(() => holding.calls > callsBeforeWake, "唤醒之后那一轮请求到了模型那里");
  await ended;

  // 判据：第三句仍然拿到回执 —— 那一趟请求体里有它，历史里它也有一句回话
  expect(holding.asked.at(-1)).toContain("重启段第三句");
  const after = rowsOf(app, row.id);
  expect(after.filter((message) => message.id === third.messageId).length).toBe(1);
  const at = after.findIndex((message) => message.id === third.messageId);
  const reply = after
    .slice(at + 1)
    .filter((message) => message.role === "assistant")
    .at(-1);
  expect(textOf(reply)).toBe(REPLY);
  // 这一条回答指名答的就是第三句：那一格（`MessageRow.answers`）就是下一轮装载划不划掉它的事实
  expect(reply?.answers).toContain(third.messageId);
}

describe("停机重开之后那一句没被答过的输入仍然拿到回执", () => {
  it("占位晚于第三句落库（红过的那一次）：唤醒之后第三句仍然拿到回执", async () => {
    await sentenceStillGetsAnswered(true);
  }, 30_000);

  it("占位早于第三句落库（反过来那一支）：唤醒之后第三句仍然拿到回执", async () => {
    await sentenceStillGetsAnswered(false);
  }, 30_000);

  /**
   * 另一头：真的答过的那一句要能被划掉，不重跑一遍。
   *
   * 「只唤醒」那一条目（正文早就在历史里）取件时不销账 —— 库里那一行记的是「这一句还欠一轮」，
   * 它要一直留到有人真的答了为止。于是它下一次装载就只有一条路可走：`answeredAlready` 能证明它
   * 被答过（有一条回答在 `answers` 那一格指名），那一行才被划掉、那一轮才不再开跑。
   * 这一条不立着的话，同一句话每重启一次就跑一遍（用户看见回话出现两条）。
   */
  it("已经答过的那一句被划掉，不再跑一遍", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    app.sessions.patch(row.id, { name: "答过的那一句不重跑", nameSource: "user" });

    const live = await app.sessions.wake(row.id);
    const firstEnded = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "答过段第一句" });
    await firstEnded;

    // 第二句：端点把这一轮卡住；第三句于是只能压在账上（那一行就是这一条用例要追的那一行）
    holding.holdNext = true;
    live.push({ content: "答过段第二句" });
    await until(() => holding.calls === 2, "第二句那一轮请求到了模型那里");
    const third = live.push({ content: "答过段第三句" });
    await app.sessions.closeAll();
    expect(app.store.inbox.listBySession(row.id).map((entry) => entry.id)).toEqual([
      third.messageId,
    ]);

    // 唤醒一次：那一句被放回队列、跑完 —— 它还没被答过，所以它该跑
    const woken = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => woken.onTurnEnded(() => done()));
    await until(() => holding.calls === 3, "唤醒之后那一轮请求到了模型那里");
    await ended;
    // 答过了：最后那一条回答在 `answers` 那一格指名答的是它
    const answered = rowsOf(app, row.id)
      .filter((message) => message.role === "assistant")
      .at(-1);
    expect(textOf(answered)).toBe(REPLY);
    expect(answered?.answers).toContain(third.messageId);
    await app.sessions.closeAll();

    // 再唤醒：那一行被划掉（有一条回答指名答过它），不再开跑 —— 同一句话不跑第二遍
    const callsBefore = holding.calls;
    const again = await app.sessions.wake(row.id);
    expect(again.id).toBe(row.id);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(holding.calls).toBe(callsBefore);
    expect(app.store.inbox.listBySession(row.id)).toEqual([]);
  }, 30_000);
});
