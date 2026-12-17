/**
 * `session.create` / `session.resume` 上那一格 `systemPrompt`（仓主 2026-12-17 裁的那一条：模型支持把
 * system 追加在尾部就收，否则不收）。
 *
 * 三件事钉在这里：
 * - 把 system 提到请求体顶层去的那一面（messages）**建不出**带 `systemPrompt` 的会话，而且库里一行
 *   都不留 —— 协议原话是「MUST return an error instead of creating the session」，数 `session.list`；
 * - 位置保得住的两族（chat 面与 responses 面）在历史**尾部**多出一条 `role: "system"`，排在定义那几条
 *   提示词与用户级记忆那一条之后；
 * - `session.resume` 带同一段正文什么都不做（历史长度不动），不同正文追加在尾部，提走 system 的那一面
 *   照样拒。
 *
 * 台面是一台真 `App`（内存库、真定义文件、真过程表）：这一笔判的正是「哪一台模型」与「库里那几行」，
 * 两样都得是真的。只有出网没有那一步 —— 端点指着一个没人听的地址，这几条用例一句都不投。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import { coreHandlers, type CoreProcedures } from "../link/coreProcedures.js";
import type { HandlersOf } from "../link/Procedures.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../test/bed.js";

/** 三个面各一台：模型名就是这一条用例看得见的那一格（拒的那一句里带的就是它） */
const CHAT = "chat-face";
const RESPONSES = "responses-face";
const MESSAGES = "messages-face";

/** 一份配置：一条端点 + 三个面各一台模型 */
const CONFIG = {
  version: 2,
  endpoints: [{ id: "face", baseUrl: "http://127.0.0.1:1/v1", apiKey: "system-prompt-test" }],
  models: [
    { id: CHAT, endpointId: "face", modelName: CHAT, family: "chat-completions" },
    { id: RESPONSES, endpointId: "face", modelName: RESPONSES, family: "openai-responses" },
    { id: MESSAGES, endpointId: "face", modelName: MESSAGES, family: "anthropic-messages" },
  ],
};

/** 定义里那一条提示词：建一段会话时它落在历史最前面 */
const DEFINITION_PROMPT = "You are the system prompt testbed assistant.";

/** 这一次要追加的那一段 */
const PROMPT = "Always answer in one short sentence.";

/** 这一份用例起过的那几台宿主：`afterEach` 把它们的临时数据根删掉 */
const opened: { readonly root: string }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await rm(one.root, { recursive: true, force: true });
});

/** 这几条用例从历史那几行里读的三格：角色、正文、`hidden` */
interface HistoryRow {
  readonly role?: string;
  readonly content?: unknown;
  readonly hidden?: boolean;
}

interface Bench {
  readonly app: App;
  readonly handlers: HandlersOf<CoreProcedures>;
  readonly workspaceId: string;
  /** 历史里那一条用户级记忆的正文（它排在客户端那一条之前，这条用例靠它认次序） */
  readonly memoryFile: string;
  /** 建一段会话；`systemPrompt` 那一格给不给由调用方定（`undefined` 就是不写这一格） */
  create(systemPrompt?: string): Promise<string>;
  /** 这一段此刻的历史（有活物读内存那一份，没有活物读库 —— 两条都走同一条过程） */
  historyOf(sessionId: string): Promise<readonly HistoryRow[]>;
  /** 库里一共有几段会话（数 `session.list`） */
  count(): Promise<number>;
}

/**
 * 起一台真宿主，全局默认模型指着这一台（建会话走三级解析的第三级）。
 *
 * 定义文件要真的写在盘上：`session.resume` 叫醒那一步会现读一条定义（`Sessions.bootstrap`），读不到
 * 就按「定义不在」处置 —— 那一段的权限会变成 `DENY_ALL`，而这几条用例要的是一段正常的会话。
 */
async function hostFor(defaultModel: string): Promise<Bench> {
  const root = await tempDir("agents-system-prompt-");
  opened.push({ root });
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "System prompt testbed",
      messages: [{ role: "system", content: DEFINITION_PROMPT }],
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
    // 全局默认模型那一格住在设置里（`TRD.md` §18.3）：三级解析的第三级读的就是它
    settings: { read: async () => JSON.stringify({ defaultModel }), write: async () => {} },
    paths,
    seed: testSeed(),
    log: { warn: () => undefined, error: () => undefined },
  });
  seedCatalog(app, CONFIG);
  // 不调 `App.start()`：那一趟会顺着出厂清单把上面那份定义重写一遍
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();

  const handlers = coreHandlers(app);
  const ensured = await handlers["workspace.ensure"]({ cwd }, { app });
  const workspaceId = ensured.workspace.id;

  return {
    app,
    handlers,
    workspaceId,
    memoryFile: paths.memoryFile,
    async create(systemPrompt) {
      const created = await handlers["session.create"](
        { workspaceId, ...(systemPrompt === undefined ? {} : { systemPrompt }) },
        { app },
      );
      return created.session.id;
    },
    async historyOf(sessionId) {
      const history = await handlers["session.history"]({ sessionId }, { app });
      return history.messages;
    },
    async count() {
      const listed = await handlers["session.list"]({}, { app });
      return listed.sessions.length;
    },
  };
}

describe("session.create 的 systemPrompt", () => {
  it("messages 面：拒 -32602 那一档，而且一行会话都不建", async () => {
    const bench = await hostFor(MESSAGES);
    expect(await bench.count()).toBe(0);

    await expect(bench.create(PROMPT)).rejects.toMatchObject({ category: "invalid-params" });

    // 建行那一格排在这道门之后：拒了之后库里一段都没有
    expect(await bench.count()).toBe(0);
  });

  it("那一句里说清是哪台模型：收不了的是它，不是「参数写错了」", async () => {
    const bench = await hostFor(MESSAGES);

    await expect(bench.create(PROMPT)).rejects.toThrow(MESSAGES);
  });

  it("chat 面：尾部多出一条 role: system，正文就是给的那一段", async () => {
    const bench = await hostFor(CHAT);

    const sessionId = await bench.create(PROMPT);
    const messages = await bench.historyOf(sessionId);

    expect(messages.at(-1)).toMatchObject({ role: "system", content: PROMPT });
    // 它是宿主代客户端落的一条，不是谁说的话：界面上不画（与用户级记忆那一条同一个口径）
    expect(messages.at(-1)?.hidden).toBe(true);
    // 次序：定义里那一条在前，用户级记忆那一条在它前面，客户端这一段在尾部
    expect(messages[0]).toMatchObject({ role: "system", content: DEFINITION_PROMPT });
    expect(String(messages.at(-2)?.content)).toContain(bench.memoryFile);
  });

  it("responses 面：同样收得下（位置保得住的那一族）", async () => {
    const bench = await hostFor(RESPONSES);

    const sessionId = await bench.create(PROMPT);
    const messages = await bench.historyOf(sessionId);

    expect(messages.at(-1)).toMatchObject({ role: "system", content: PROMPT });
  });

  it("不带这一格：历史上一条客户端提示词都没有（这一笔之前逐字相同）", async () => {
    const bench = await hostFor(MESSAGES);

    const sessionId = await bench.create();
    const messages = await bench.historyOf(sessionId);

    expect(messages.some((message) => message.content === PROMPT)).toBe(false);
  });
});

describe("session.resume 的 systemPrompt", () => {
  it("同一段正文：历史长度不动，尾部还是那一条", async () => {
    const bench = await hostFor(CHAT);
    const sessionId = await bench.create(PROMPT);
    const before = await bench.historyOf(sessionId);

    await bench.handlers["session.resume"]({ sessionId, systemPrompt: PROMPT }, { app: bench.app });

    const after = await bench.historyOf(sessionId);
    expect(after).toHaveLength(before.length);
    expect(after.filter((message) => message.content === PROMPT)).toHaveLength(1);
  });

  it("不同的正文：尾部多出一条（原来那一条留着）", async () => {
    const bench = await hostFor(CHAT);
    const sessionId = await bench.create(PROMPT);
    const before = await bench.historyOf(sessionId);

    await bench.handlers["session.resume"](
      { sessionId, systemPrompt: "Answer in two sentences." },
      { app: bench.app },
    );

    const after = await bench.historyOf(sessionId);
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ role: "system", content: "Answer in two sentences." });
    // 建会话那一条还在原处（不是被换掉的那一种改写）
    expect(after.filter((message) => message.content === PROMPT)).toHaveLength(1);
  });

  it("建会话时没带、现在带了：按同一道门追加在尾部", async () => {
    const bench = await hostFor(RESPONSES);
    const sessionId = await bench.create();
    const before = await bench.historyOf(sessionId);

    await bench.handlers["session.resume"]({ sessionId, systemPrompt: PROMPT }, { app: bench.app });

    const after = await bench.historyOf(sessionId);
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ role: "system", content: PROMPT });
  });

  it("messages 面：带新的一段就拒，历史一个字不动", async () => {
    const bench = await hostFor(MESSAGES);
    const sessionId = await bench.create();
    const before = await bench.historyOf(sessionId);

    await expect(
      bench.handlers["session.resume"]({ sessionId, systemPrompt: PROMPT }, { app: bench.app }),
    ).rejects.toMatchObject({ category: "invalid-params" });

    const after = await bench.historyOf(sessionId);
    expect(after).toHaveLength(before.length);
  });

  it("不带这一格：什么都不做（叫醒照旧）", async () => {
    const bench = await hostFor(MESSAGES);
    const sessionId = await bench.create();
    const before = await bench.historyOf(sessionId);

    const resumed = await bench.handlers["session.resume"]({ sessionId }, { app: bench.app });

    expect(resumed.sessionId).toBe(sessionId);
    expect(await bench.historyOf(sessionId)).toHaveLength(before.length);
  });
});
