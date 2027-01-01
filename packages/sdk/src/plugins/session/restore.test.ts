import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import {
  pathsUnder,
  tempDir,
  testSeed,
  until,
  seedCatalog,
  writeSettings,
} from "../../../test/bed.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

const REPLY = "假答复";

const TOOL_NAME = "exist";

const LOST_TOOL_RESULT_TEXT =
  "This tool result was not persisted: the previous process was gone before it finished writing it";

const holding = {
  holdNext: false,

  toolNext: false,

  halfToolNext: false,

  toolName: TOOL_NAME,

  calls: 0,

  asked: [] as string[][],

  roles: [] as string[][],

  ids: [] as string[],

  release: (): void => {},
};

class HoldingModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "holding";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    holding.calls += 1;
    holding.asked.push(
      request.messages
        .filter((message) => message.role === "user")
        .map((message) => (typeof message.content === "string" ? message.content : "")),
    );
    holding.roles.push(request.messages.map((message) => message.role));
    holding.ids.push(request.messages.map((message) => message.tool_call_id ?? "").join(","));
    if (holding.toolNext) {
      holding.toolNext = false;
      holding.halfToolNext = false;
      yield {
        tool_calls: [
          {
            index: 0,
            id: `call-${holding.calls}`,
            type: "function",
            function: { name: holding.toolName, arguments: JSON.stringify({ path: "nope.txt" }) },
          },
        ],
      };
      return;
    }
    if (holding.halfToolNext) {
      holding.halfToolNext = false;
      yield {
        tool_calls: [
          {
            index: 0,
            id: `call-${holding.calls}`,
            type: "function",
            function: { name: TOOL_NAME, arguments: "" },
          },
        ],
      };
      await new Promise<void>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("这次请求被中止了")), {
          once: true,
        });
      });
      return;
    }
    if (holding.holdNext) {
      holding.holdNext = false;

      await new Promise<void>((resolve, reject) => {
        holding.release = resolve;
        init?.signal?.addEventListener("abort", () => reject(new Error("这次请求被中止了")), {
          once: true,
        });
      });
      holding.release = () => {};
    }
    yield { content: REPLY };
  }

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

const HOLD_FAMILY = "test-holding-restore";
MODEL_FAMILIES[HOLD_FAMILY] = HoldingModel;

const HOLD_CONFIG = {
  version: 2,
  endpoints: [{ id: "holding", base_url: "http://127.0.0.1:1/v1", api_key: "restore-test" }],
  text_models: [
    { id: "holding", endpoint_id: "holding", model_name: "holding", family: HOLD_FAMILY },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  holding.holdNext = false;
  holding.toolNext = false;
  holding.toolName = TOOL_NAME;
  holding.release();
  holding.calls = 0;
  holding.asked = [];
  holding.roles = [];
  holding.ids = [];
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

async function testbed(
  settings: Record<string, unknown> = {},
): Promise<{ readonly app: App; readonly cwd: string }> {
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
      },
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ default_model: "holding", ...settings }));

  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  await seedCatalog(paths, HOLD_CONFIG);
  await app.start();
  opened.push({ root, app });
  return { app, cwd };
}

const gate = {
  armed: false,
  entered: false,
  release: (): void => {},
};

async function rowsOf(app: App, session_id: string): Promise<MessageRow[]> {
  return await app.store.sessionMessages.listBySession(session_id);
}

function textOf(row: AgentNS.Message | undefined): string {
  return typeof row?.content === "string" ? row.content : "";
}

function userRow(id: string, text: string): MessageRow {
  return {
    id,
    created_at: 1_700_000_000_000,
    role: AgentNS.Role.User,
    content: text,
    source: { kind: "user" },
  };
}

async function sentenceStillGetsAnswered(latePlaceholder: boolean): Promise<void> {
  const { app, cwd } = await testbed();
  const workspace = await app.workspaces.ensure(cwd);
  const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });

  await app.sessions.patch(row.id, { name: "重启之后那句话还要被答", name_source: "user" });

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

  const firstEnded = new Promise<void>((done) => live.onTurnEnded(() => done()));
  await live.push({ content: "重启段第一句" });
  await firstEnded;
  expect(holding.calls).toBe(1);

  holding.holdNext = true;
  if (latePlaceholder) {
    gate.armed = true;
    gate.entered = false;
  }
  await live.push({ content: "重启段第二句" });
  await (latePlaceholder
    ? until(() => gate.entered, "第二句那批消息进到 innerLoopStart 那一档钩子")
    : until(() => holding.calls === 2, "第二句那一轮请求到了模型那里"));

  const assistantsAtThirdPush = live.agent.messages.filter(
    (message) => message.role === "assistant",
  ).length;
  const third = await live.push({ content: "重启段第三句" });
  if (latePlaceholder) gate.release();
  await until(() => holding.calls === 2, "第二句那一轮请求到了模型那里");

  await app.sessions.closeAll();

  const afterStop = await rowsOf(app, row.id);
  const abortRow = afterStop.filter((message) => message.role === "assistant").at(-1);
  const stoppedThird = afterStop.find((message) => message.id === third.message_id);
  expect(abortRow).toBeDefined();
  expect(stoppedThird).toBeDefined();

  expect(assistantsAtThirdPush).toBe(latePlaceholder ? 1 : 2);

  expect(abortRow?.status).toBe("abort");
  expect(textOf(abortRow)).toBe("");

  const callsBeforeWake = holding.calls;
  const woken = await app.sessions.wake(row.id);
  const ended = new Promise<void>((done) => woken.onTurnEnded(() => done()));
  await until(() => holding.calls > callsBeforeWake, "唤醒之后那一轮请求到了模型那里");
  await ended;

  expect(holding.asked.at(-1)).toContain("重启段第三句");
  const after = await rowsOf(app, row.id);
  expect(after.filter((message) => message.id === third.message_id).length).toBe(1);
  const at = after.findIndex((message) => message.id === third.message_id);
  const reply = after
    .slice(at + 1)
    .filter((message) => message.role === "assistant")
    .at(-1);
  expect(textOf(reply)).toBe(REPLY);

  expect(
    (await app.store.sessionInbox.listBySession(row.id)).map((entry) => entry.id),
  ).not.toContain(third.message_id);
}

describe("装载：历史按 id 装、账按 id 清、欠不欠一轮看历史末尾", () => {
  it("末尾那一轮没吐出字就被中断：唤醒之后那一轮跑起来，第三句拿到回执（占位晚于第三句落库）", async () => {
    await sentenceStillGetsAnswered(true);
  }, 30_000);

  it("同上，占位早于第三句落库（末尾本来就是用户消息）：第三句照样拿到回执", async () => {
    await sentenceStillGetsAnswered(false);
  }, 30_000);

  it("末尾是工具结果：唤醒之后接着跑，工具那一轮不重开", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "工具结果那个会话", name_source: "user" });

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
    await live.push({ content: "工具段那句话" });
    await until(
      () => live.agent.messages.some((message) => message.role === "tool"),
      "工具结果落进历史",
    );
    await until(() => held.entered, "工具之后那一趟请求进到 innerLoopStart 那一档钩子");

    const closing = app.sessions.closeAll();
    await until(() => live.agent.isInboxInputPaused, "停机已经把这个会话的输入闸关上（硬着陆了）");
    held.release();
    await closing;

    const afterStop = await rowsOf(app, row.id);
    expect(afterStop.at(-1)?.role).toBe("tool");
    expect(holding.calls).toBe(1);

    const woken = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => woken.onTurnEnded(() => done()));
    await until(() => holding.calls === 2, "唤醒之后那一轮请求到了模型那里");
    await ended;

    expect(holding.roles.at(-1)?.at(-1)).toBe("tool");
    expect(holding.asked.at(-1)).toEqual(["工具段那句话"]);
    expect(textOf((await rowsOf(app, row.id)).at(-1))).toBe(REPLY);

    expect((await rowsOf(app, row.id)).filter((message) => message.role === "tool").length).toBe(1);
  }, 30_000);

  it("末尾是 assistant 定稿：唤醒之后不开新的一轮", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "答完了就不再开一轮", name_source: "user" });

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await live.push({ content: "定稿段那句话" });
    await ended;
    expect(holding.calls).toBe(1);
    await app.sessions.closeAll();
    expect((await rowsOf(app, row.id)).at(-1)?.status).toBe("completed");

    const rowsBeforeWake = await rowsOf(app, row.id);
    const again = await app.sessions.wake(row.id);
    expect(again.id).toBe(row.id);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(holding.calls).toBe(1);
    expect((await rowsOf(app, row.id)).map((message) => message.id)).toEqual(
      rowsBeforeWake.map((message) => message.id),
    );
  }, 30_000);

  it("账上正文已在历史里的行被清掉，剩下的放回队列", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "账按 id 清", name_source: "user" });

    await app.store.sessionMessages.upsert(row.id, userRow("landed-1", "已经在历史里的那句话"));
    await app.store.sessionInbox.insert(row.id, {
      id: "landed-1",
      content: "已经在历史里的那句话",
      created_at: 1_700_000_000_000,
      priority: "high",
      source: { kind: "user" },
    });
    await app.store.sessionInbox.insert(row.id, {
      id: "waiting-2",
      content: "还在账上等的那句话",
      created_at: 1_700_000_001_000,
      priority: "high",
      source: { kind: "user" },
    });

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await ended;

    expect(holding.asked.at(-1)).toEqual(["已经在历史里的那句话", "还在账上等的那句话"]);
    expect((await rowsOf(app, row.id)).filter((message) => message.id === "landed-1").length).toBe(
      1,
    );
    expect(live.agent.messages.filter((message) => message.id === "waiting-2").length).toBe(1);

    expect((await app.store.sessionInbox.listBySession(row.id)).map((entry) => entry.id)).toEqual([
      "waiting-2",
    ]);
  }, 30_000);

  it("上一趟进程留下的 pending 工具结果：装载时算作被中断，补上丢失理由后照常发出去", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "半截工具轮的会话", name_source: "user" });

    await app.store.sessionMessages.upsert(row.id, {
      id: "half-call",
      created_at: 1_700_000_000_000,
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      tool_calls: [
        { index: 0, id: "call-p", type: "function", function: { name: "exec", arguments: "{}" } },
      ],
    });
    await app.store.sessionMessages.upsert(row.id, {
      id: "half-result",
      created_at: 1_700_000_000_050,
      role: AgentNS.Role.Tool,
      tool_call_id: "call-p",
      name: "exec",
      content: "",
      status: AgentNS.MessageStatus.Pending,
    });

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await until(() => holding.calls === 1, "唤醒之后那一轮请求到了模型那里");
    await ended;

    expect(holding.roles.at(-1)?.slice(-2)).toEqual(["assistant", "tool"]);
    const result = (await rowsOf(app, row.id)).find((message) => message.id === "half-result");
    expect(result?.status).toBe(AgentNS.MessageStatus.Aborted);
    expect(textOf(result)).toBe(LOST_TOOL_RESULT_TEXT);
  }, 30_000);

  it("中途被打断、已经吐出 tool_calls 的助手：下一轮带上它，工具结果按策略补中断理由", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "中途打断的半截工具轮", name_source: "user" });

    const live = await app.sessions.wake(row.id);
    holding.halfToolNext = true;
    await live.push({ content: "跑到一半我打断你" });
    await until(
      () => live.agent.messages.some((message) => (message.tool_calls?.length ?? 0) > 0),
      "模型已经吐出 tool_calls",
    );
    await app.sessions.cancel(row.id);
    await until(
      () =>
        live.agent.messages.some(
          (message) => message.role === "assistant" && message.status === "abort",
        ),
      "那一轮标成被中断",
    );

    await app.sessions.continueRun(row.id);
    await live.push({ content: "接着来" });
    await until(() => holding.calls === 2, "下一轮请求到了模型那里");

    expect(holding.roles.at(-1)?.slice(-4)).toEqual(["user", "assistant", "tool", "user"]);
    const rows = await rowsOf(app, row.id);
    const callAt = rows.findIndex((message) => message.role === "assistant");
    expect(rows[callAt]?.status).toBe(AgentNS.MessageStatus.Aborted);
    const result = rows[callAt + 1];
    expect(result?.role).toBe(AgentNS.Role.Tool);
    expect(result?.tool_call_id).toMatch(/^call-/);
    expect(result?.status).toBe(AgentNS.MessageStatus.Aborted);
    expect(textOf(result)).toBe("the user interrupted the session");
  }, 30_000);

  it("中途被打断且策略是 drop：这一轮从历史和账上一起消失", async () => {
    const { app, cwd } = await testbed({ aborted_strategy: "drop" });
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "中途打断就整轮出列", name_source: "user" });

    const live = await app.sessions.wake(row.id);
    holding.halfToolNext = true;
    await live.push({ content: "跑到一半我打断你" });
    await until(
      () => live.agent.messages.some((message) => (message.tool_calls?.length ?? 0) > 0),
      "模型已经吐出 tool_calls",
    );
    await app.sessions.cancel(row.id);
    await until(
      () =>
        live.agent.messages.some(
          (message) => message.role === "assistant" && message.status === "abort",
        ),
      "那一轮标成被中断",
    );

    await app.sessions.continueRun(row.id);
    await live.push({ content: "接着来" });
    await until(() => holding.calls === 2, "下一轮请求到了模型那里");

    expect(holding.roles.at(-1)?.slice(-2)).toEqual(["user", "user"]);
    expect(
      (await rowsOf(app, row.id)).filter((message) => message.role === "assistant"),
    ).toHaveLength(1);
  }, 30_000);

  it("助手消息的工具结果整行都没落下：助手保留，结果位置补一条 aborted 占位并落账", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "结果行丢了的会话", name_source: "user" });

    await app.store.sessionMessages.upsert(row.id, {
      id: "lost-call",
      created_at: 1_700_000_000_000,
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      tool_calls: [
        { index: 0, id: "call-x", type: "function", function: { name: "exec", arguments: "{}" } },
      ],
    });
    await app.store.sessionMessages.upsert(row.id, userRow("lost-words", "接着说"));

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await until(() => holding.calls === 1, "唤醒之后那一轮请求到了模型那里");
    await ended;

    expect(holding.roles.at(-1)?.slice(-3)).toEqual(["assistant", "tool", "user"]);

    const rows = await rowsOf(app, row.id);
    const at = rows.findIndex((message) => message.id === "lost-call");
    expect(rows[at + 1]?.role).toBe(AgentNS.Role.Tool);
    expect(rows[at + 1]?.tool_call_id).toBe("call-x");
    expect(rows[at + 1]?.status).toBe(AgentNS.MessageStatus.Aborted);
    expect(textOf(rows[at + 1])).toBe(LOST_TOOL_RESULT_TEXT);
  }, 30_000);

  it("上一趟留下的 abort 与 error 工具结果：装载后状态原样保留并照常发出去", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "四态跨重启", name_source: "user" });

    await app.store.sessionMessages.upsert(row.id, userRow("asked-1", "两把工具都叫过"));
    await app.store.sessionMessages.upsert(row.id, {
      id: "kept-calls",
      created_at: 1_700_000_000_050,
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      tool_calls: [
        { index: 0, id: "call-a", type: "function", function: { name: "exec", arguments: "{}" } },
        { index: 1, id: "call-b", type: "function", function: { name: "exec", arguments: "{}" } },
      ],
    });
    await app.store.sessionMessages.upsert(row.id, {
      id: "result-a",
      created_at: 1_700_000_000_060,
      role: AgentNS.Role.Tool,
      tool_call_id: "call-a",
      name: "exec",
      content: "the user interrupted the session",
      status: AgentNS.MessageStatus.Aborted,
    });
    await app.store.sessionMessages.upsert(row.id, {
      id: "result-b",
      created_at: 1_700_000_000_061,
      role: AgentNS.Role.Tool,
      tool_call_id: "call-b",
      name: "exec",
      content: "tool exec failed: 炸了",
      status: AgentNS.MessageStatus.Error,
    });
    await app.store.sessionMessages.upsert(row.id, userRow("asked-2", "接着说"));

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await until(() => holding.calls === 1, "唤醒之后那一轮请求到了模型那里");
    await ended;

    expect(holding.roles.at(-1)?.slice(-4)).toEqual(["assistant", "tool", "tool", "user"]);
    const rows = await rowsOf(app, row.id);
    expect(rows.find((message) => message.id === "result-a")?.status).toBe(
      AgentNS.MessageStatus.Aborted,
    );
    expect(rows.find((message) => message.id === "result-b")?.status).toBe(
      AgentNS.MessageStatus.Error,
    );
    expect(rows.find((message) => message.id === "kept-calls")?.status).toBe(
      AgentNS.MessageStatus.Completed,
    );
  }, 30_000);

  it("装载不改顺序：账上是什么顺序，发出去就是什么顺序（并行结果乱序也照原样）", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "重载不动顺序", name_source: "user" });

    const callA = "call-a";
    const callB = "call-b";
    await app.store.sessionMessages.upsert(row.id, {
      id: "kept-call",
      created_at: 1_700_000_000_000,
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      tool_calls: [
        { index: 0, id: callA, type: "function", function: { name: "exec", arguments: "{}" } },
        { index: 1, id: callB, type: "function", function: { name: "read", arguments: "{}" } },
      ],
    });
    await app.store.sessionMessages.upsert(row.id, {
      id: "kept-result-b",
      created_at: 1_700_000_000_050,
      role: AgentNS.Role.Tool,
      tool_call_id: callB,
      name: "read",
      content: "B 的结果",
      status: AgentNS.MessageStatus.Completed,
    });
    await app.store.sessionMessages.upsert(row.id, {
      id: "kept-result-a",
      created_at: 1_700_000_000_050,
      role: AgentNS.Role.Tool,
      tool_call_id: callA,
      name: "exec",
      content: "A 的结果",
      status: AgentNS.MessageStatus.Completed,
    });
    await app.store.sessionMessages.upsert(row.id, userRow("kept-words", "接着说"));

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await until(() => holding.calls === 1, "唤醒之后那一轮请求到了模型那里");
    await ended;

    expect(holding.roles.at(-1)?.slice(-4)).toEqual(["assistant", "tool", "tool", "user"]);
    expect(
      holding.ids
        .at(-1)
        ?.split(",")
        .filter((id) => id !== ""),
    ).toEqual([callB, callA]);
  }, 30_000);

  it("工具还在跑时插进来的那句话，账上排在工具结果后面", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "插话不越队", name_source: "user" });

    const held = { armed: false, entered: false, release: (): void => {} };
    app.pipelines.use("unknownTool", async (_input, next) => {
      if (held.armed) {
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
    await live.push({ content: "先叫工具" });
    await until(() => held.entered, "工具那一趟停在 unknownTool 那一档钩子");

    const said = "工具还在跑的时候插一句";
    await live.push({ content: said });
    held.release();
    await until(
      () => live.agent.messages.some((message) => textOf(message) === said),
      "插进来的那句话进了历史",
    );
    await app.sessions.closeAll();

    const rows = await rowsOf(app, row.id);
    const resultAt = rows.findIndex((message) => message.role === "tool");
    const spokenAt = rows.findIndex((message) => textOf(message) === said);
    expect(resultAt).toBeGreaterThanOrEqual(0);
    expect(spokenAt).toBeGreaterThan(resultAt);
  }, 30_000);

  it("同一句话不会被落两遍：inbox 行与同 id 的消息行摆在一起，历史里只有一条", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.patch(row.id, { name: "同一句话不落两遍", name_source: "user" });

    const sameId = "same-sentence";
    await app.store.sessionMessages.upsert(row.id, userRow(sameId, "同一句话就一句"));
    await app.store.sessionInbox.insert(row.id, {
      id: sameId,
      content: "同一句话就一句",
      created_at: 1_700_000_000_000,
      priority: "high",
      source: { kind: "user" },
    });

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await ended;

    expect((await rowsOf(app, row.id)).filter((message) => message.id === sameId).length).toBe(1);
    expect(holding.asked.at(-1)).toEqual(["同一句话就一句"]);
    expect(live.agent.messages.filter((message) => message.id === sameId).length).toBe(1);
  }, 30_000);
});
