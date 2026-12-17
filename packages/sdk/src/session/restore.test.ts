/**
 * 装载的三条规则：历史按 id 装、账按 id 清、欠不欠一轮看历史末尾。
 *
 * 为什么是这一条（`TRD.md` §13 的「人会做错、且错了没人发现」）：装载那一刻要从库里把「哪几句话还
 * 欠一轮」装回内存，判错一条的后果是**静默丢话** —— 用户压在队列里那一句重启之后没了，而库里每
 * 一条看着都正常，没有任何地方会报错。
 *
 * 判据今天只有一条：**历史末尾那一条是什么**（`Session` 的 `owesRound`）。它是协议自带的 —— 请求体
 * 停在最后一条「说完了」的消息上（内核 `visibleMessages()`），于是末尾那一条决定了模型该不该开口。
 * 旧版不这么判：它在 `MessageRow` 上留了一格 `answers`（「这一条回答答了哪几句」，一条映射表），
 * 拿它去划「已经答过」的账 —— 而那一格解决的是一个不存在的问题：`messages` 与 `inbox` 两张表以同一
 * 个 id 为键，同一句话在两张表里是同一条，重复天然被吸收。
 *
 * 五条用例就是那一笔的判据：
 * 1. 末尾那一轮一个字都没吐出来就被中断（按 `drop` 处置：半截被删掉，末尾回到用户话）→ 唤醒之后
 *    那一轮跑起来，那几句话都拿到回执；
 * 2. 末尾是工具结果 → 唤醒之后接着跑，工具那一轮不重开；
 * 3. 末尾是 assistant 定稿 → 不开新的一轮（模型请求次数不增）；
 * 4. 账上正文已在历史里的行被清掉，剩下的放回队列；
 * 5. 同一句话不会被落两遍：一条 inbox 行与一条同 id 的 message 行摆在一起，装载后历史里只有一条、
 *    请求体里那一句只出现一次。
 *
 * 台面是真的 `App`（真的 `Sessions`、真的 `Session`、真的 `restore()`、真的停机与唤醒），只有模型是
 * 一台进程内的替身：它能把一趟答复停在半路、能按用例要求交回一次工具调用，并把它收到的每一趟请求
 * 记下来（回执就是「请求体里有这一句」）。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import type { MessageRow } from "../store/Store.js";
import { pathsUnder, tempDir, testSeed, until, seedCatalog } from "../../test/bed.js";

/** 替身回的那句话：从头到尾只有这一句（这一条用例不看正文，只看「有没有人回」） */
const REPLY = "假答复";

/** 替身交回的那一次工具调用调的哪一把：`exist` 是最省事的那一把（只回答路径在不在，不写任何东西） */
const TOOL_NAME = "exist";

/**
 * 用例这一侧拿捏那台替身的手柄（与 `updates.test.ts` 同一手：模型由 `resolveModel` 按族名现造，
 * 用例手里没有它的引用）。
 */
const holding = {
  /** 下一趟请求停在答复之前，等 `release()` */
  holdNext: false,
  /** 下一趟请求交回一次工具调用（`exist`）而不是一句正文 */
  toolNext: false,
  /** 几趟请求进来过 */
  calls: 0,
  /** 每一趟请求体里那几句人话（按请求次序）：回执就是「这一句在里面」 */
  asked: [] as string[][],
  /** 每一趟请求体的角色序列（按请求次序）：末尾那一格就是「模型接着谁的话说」 */
  roles: [] as string[][],
  /** 卡着的那一趟要放行时叫它（没人卡着时是一句空话） */
  release: (): void => {},
};

/** 一台进程内的模型：能停住、能交回一次工具调用，并把每一趟请求记下来 */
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
    holding.roles.push(request.messages.map((message) => message.role));
    if (holding.toolNext) {
      holding.toolNext = false;
      yield {
        tool_calls: [
          {
            index: 0,
            id: `call-${holding.calls}`,
            type: "function",
            function: { name: TOOL_NAME, arguments: JSON.stringify({ path: "nope.txt" }) },
          },
        ],
      };
      return;
    }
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
};

/** 这一份用例起过的那几台：`afterEach` 逐个收会话、删临时目录 */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  holding.holdNext = false;
  holding.toolNext = false;
  holding.release();
  holding.calls = 0;
  holding.asked = [];
  holding.roles = [];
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
    // 偏好那几格住在 `settings.json`（`TRD.md` §18.3）：全局默认模型是设置，不是端点/模型那一份里的
    settings: { read: async () => JSON.stringify({ defaultModel: "holding" }), write: async () => {} },
    paths,
    seed: testSeed(),
    log: { warn: () => undefined, error: () => undefined },
  });
  seedCatalog(app, HOLD_CONFIG);
  await app.settings.load();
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
  return app.store.sessionMessages.listBySession(sessionId);
}

/** 一条消息的正文（这些消息都是纯文本：替身只吐一句话） */
function textOf(row: AgentNS.Message | undefined): string {
  return typeof row?.content === "string" ? row.content : "";
}

/** 一句话那一行用户消息（直接摆进库的：用它当「正文已经在历史里」的那一条） */
function userRow(id: string, text: string): MessageRow {
  return {
    id,
    createdAt: 1_700_000_000_000,
    role: AgentNS.Role.User,
    content: text,
    source: { kind: "user" },
  };
}

/**
 * 用例 1（那一笔要的那一条）：第一句正常跑完 → 第二句那一轮被端点卡住 → 第三句压在队列里 → 停机 →
 * 唤醒 → 第三句要被答。
 *
 * `latePlaceholder` 立着时把第二句那一轮的 assistant 占位推到第三句落库之后（那一轮在中断之后
 * 在库里排在第三句后面）；不立着时占位在第三句之前就造出来了。
 *
 * 中断处置用出厂那一格（`keep`），可那一轮的字一个都没吐出来（端点把答复卡在 pipe 里）：内核
 * `repair()` 在下一批批头留不下它（`keepsAbortedAnswer`），末尾于是回到第三句那句用户话 ——
 * 末尾判据说「欠一轮」。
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
  live.push({ content: "重启段第二句" });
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
  // 占位）还是还没造（只有 1 条回话）。占位晚的那一支就是旧版红过的那一次
  expect(assistantsAtThirdPush).toBe(latePlaceholder ? 1 : 2);
  // 停机那一刻在途那一轮落成的那一条：一个字都没吐出来就被中断（出厂 `keep` 也留不下它）
  expect(abortRow?.status).toBe("abort");
  expect(textOf(abortRow)).toBe("");

  // 唤醒：装回历史、账按 id 清干净、末尾欠一轮就在内存里叫一轮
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
  // 那一行的账：正文已经在 `messages` 里，装载时按 id 销掉 —— 账上不留一行「还欠一轮」
  expect(app.store.sessionInbox.listBySession(row.id).map((entry) => entry.id)).not.toContain(
    third.messageId,
  );
}

describe("装载：历史按 id 装、账按 id 清、欠不欠一轮看历史末尾", () => {
  it("末尾那一轮没吐出字就被中断：唤醒之后那一轮跑起来，第三句拿到回执（占位晚于第三句落库）", async () => {
    await sentenceStillGetsAnswered(true);
  }, 30_000);

  it("同上，占位早于第三句落库（末尾本来就是用户消息）：第三句照样拿到回执", async () => {
    await sentenceStillGetsAnswered(false);
  }, 30_000);

  /**
   * 末尾是工具结果：唤醒之后接着跑，工具那一轮不重开。
   *
   * 停机停在「工具结果已经落进历史、下一趟请求还没发出去」那一格（`innerLoopStart` 那一档钩子卡住
   * 第二次请求，内核放行之后头一件事是 `if (this.killed) return;`）。于是库里的末尾就是那条
   * `role: "tool"` 的消息 —— 判据说欠一轮，唤醒之后那一轮请求体的末尾就是它。
   */
  it("末尾是工具结果：唤醒之后接着跑，工具那一轮不重开", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    app.sessions.patch(row.id, { name: "工具结果那一格", nameSource: "user" });

    // 工具结果已经进历史之后才卡：那一趟请求（第一次进内循环）照跑
    const held = { armed: false, entered: false, release: (): void => {} };
    app.pipelines.use("innerLoopStart", async (input, next) => {
      if (held.armed && input.agent.messages.some((message) => message.role === "tool")) {
        held.armed = false;
        held.entered = true;
        await new Promise<void>((resolve) => {
          held.release = resolve;
        });
        held.release = (): void => {};
      }
      return next();
    });

    const live = await app.sessions.wake(row.id);
    holding.toolNext = true;
    held.armed = true;
    live.push({ content: "工具段那一句" });
    await until(
      () => live.agent.messages.some((message) => message.role === "tool"),
      "工具结果落进历史",
    );
    await until(() => held.entered, "工具之后那一趟请求进到 innerLoopStart 那一档钩子");

    // 停机：内核对放行之后的头一件事就是看 `killed`，所以这一停不会补出第二条 assistant 占位
    const closing = app.sessions.closeAll();
    await until(() => live.agent.isInboxInputPaused, "停机已经把这一段的输入闸关上（硬着陆了）");
    held.release();
    await closing;

    const afterStop = rowsOf(app, row.id);
    expect(afterStop.at(-1)?.role).toBe("tool");
    expect(holding.calls).toBe(1);

    // 唤醒：末尾是工具结果 → 欠一轮 → 内存里叫一轮，不写任何账行
    const woken = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => woken.onTurnEnded(() => done()));
    await until(() => holding.calls === 2, "唤醒之后那一轮请求到了模型那里");
    await ended;

    // 那一趟请求接着那条工具结果说：角色序列末尾就是它，人话只有原来那一句
    expect(holding.roles.at(-1)?.at(-1)).toBe("tool");
    expect(holding.asked.at(-1)).toEqual(["工具段那一句"]);
    expect(textOf(rowsOf(app, row.id).at(-1))).toBe(REPLY);
    // 工具那一轮不重开：历史里仍只有那一条工具结果
    expect(rowsOf(app, row.id).filter((message) => message.role === "tool").length).toBe(1);
  }, 30_000);

  /**
   * 末尾是 assistant 定稿：唤醒之后不开新的一轮。
   * 判据是模型请求次数不增 —— 这一格错了，用户每次打开会话都会被白跑一轮。
   */
  it("末尾是 assistant 定稿：唤醒之后不开新的一轮", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    app.sessions.patch(row.id, { name: "答完了就不再开一轮", nameSource: "user" });

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "定稿段那一句" });
    await ended;
    expect(holding.calls).toBe(1);
    await app.sessions.closeAll();
    expect(rowsOf(app, row.id).at(-1)?.status).toBe("completed");

    // 唤醒之前那一刻库里那几行：头部的提示词、用户级记忆、一问一答各几条都不重要 —— 判的是这一趟
    // 唤醒往库里加了没有（一行都不加）
    const rowsBeforeWake = rowsOf(app, row.id);
    const again = await app.sessions.wake(row.id);
    expect(again.id).toBe(row.id);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // 不欠：模型一次都没有再被叫到，历史一个字节没多
    expect(holding.calls).toBe(1);
    expect(rowsOf(app, row.id).map((message) => message.id)).toEqual(
      rowsBeforeWake.map((message) => message.id),
    );
  }, 30_000);

  /**
   * 账上那两行的两种结局：正文已经在 `messages` 里的**直接删**，剩下的**全部放回队列**。
   *
   * 这两行就是停机那一刻账上的样子：投递时消息与排队行是同一个 id（`push` 一个事务里写的两行），
   * 于是「正文已在历史」那一行占绝大多数；把它放回队列，取件时 `inboxEntryMessage()` 会 append 出
   * 第二条同 id 的 user 消息 —— 请求体里那句话出现两次。
   */
  it("账上正文已在历史里的行被清掉，剩下的放回队列", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    app.sessions.patch(row.id, { name: "账按 id 清", nameSource: "user" });

    // 库里摆两行：一行正文已经在历史里（同 id 的消息行就在旁边），一行只有账、历史里没有它
    app.store.sessionMessages.upsert(row.id, userRow("landed-1", "已经在历史里的那一句"));
    app.store.sessionInbox.insert(row.id, {
      id: "landed-1",
      content: "已经在历史里的那一句",
      createdAt: 1_700_000_000_000,
      priority: "high",
      source: { kind: "user" },
    });
    app.store.sessionInbox.insert(row.id, {
      id: "waiting-2",
      content: "还在账上等的那一句",
      createdAt: 1_700_000_001_000,
      priority: "high",
      source: { kind: "user" },
    });

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await ended;

    // 正文已在历史那一行按 id 清掉了（没有重排一遍），剩下那一行放回了队列（这一趟就把它跑了）
    expect(holding.asked.at(-1)).toEqual(["已经在历史里的那一句", "还在账上等的那一句"]);
    expect(rowsOf(app, row.id).filter((message) => message.id === "landed-1").length).toBe(1);
    expect(live.agent.messages.filter((message) => message.id === "waiting-2").length).toBe(1);
    // 账上那一行不在这里清：它的正文没有落进 `messages`（这一格是 `push` 一个事务写两行造不出来的
    // 情形），取件那一处按 `landed` 留着它，好让下一次装载再放回队列 —— 那条判据不在这一笔里
    expect(app.store.sessionInbox.listBySession(row.id).map((entry) => entry.id)).toEqual(["waiting-2"]);
  }, 30_000);

  /**
   * 同一句话不会被落两遍：一条 inbox 行与一条同 id 的 message 行摆在一起。
   * 装载之后历史里只有一条、请求体里那一句只出现一次（账上那一行按 id 销掉了，没有第二次投递）。
   */
  it("同一句话不会被落两遍：inbox 行与同 id 的消息行摆在一起，历史里只有一条", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    app.sessions.patch(row.id, { name: "同一句话不落两遍", nameSource: "user" });

    const sameId = "same-sentence";
    app.store.sessionMessages.upsert(row.id, userRow(sameId, "同一句话就一句"));
    app.store.sessionInbox.insert(row.id, {
      id: sameId,
      content: "同一句话就一句",
      createdAt: 1_700_000_000_000,
      priority: "high",
      source: { kind: "user" },
    });

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await ended;

    // 历史里只有一条，请求体里那一句只出现一次
    expect(rowsOf(app, row.id).filter((message) => message.id === sameId).length).toBe(1);
    expect(holding.asked.at(-1)).toEqual(["同一句话就一句"]);
    expect(live.agent.messages.filter((message) => message.id === sameId).length).toBe(1);
  }, 30_000);
});
