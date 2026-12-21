import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import {
  pathsUnder,
  tempDir,
  testSeed,
  until,
  seedCatalog,
  writeSettings,
} from "../../../test/bed.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../../plugins/definitions/index.js";
import { ConfigPlugin } from "../../plugins/config/index.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";

const REPLY = "假答复";

const TOOL_NAME = "exist";

const holding = {
  holdNext: false,

  toolNext: false,

  calls: 0,

  asked: [] as string[][],

  roles: [] as string[][],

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
  endpoints: [{ id: "holding", baseUrl: "http://127.0.0.1:1/v1", apiKey: "restore-test" }],
  models: [{ id: "holding", endpointId: "holding", modelName: "holding", family: HOLD_FAMILY }],
};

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
      },
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ defaultModel: "holding" }));

  const app = new App({
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  seedCatalog(store, HOLD_CONFIG);
  await app.start();
  opened.push({ root, app });
  return { app, cwd };
}

const gate = {
  armed: false,
  entered: false,
  release: (): void => {},
};

function rowsOf(app: App, sessionId: string): MessageRow[] {
  return app.store.sessionMessages.listBySession(sessionId);
}

function textOf(row: AgentNS.Message | undefined): string {
  return typeof row?.content === "string" ? row.content : "";
}

function userRow(id: string, text: string): MessageRow {
  return {
    id,
    createdAt: 1_700_000_000_000,
    role: AgentNS.Role.User,
    content: text,
    source: { kind: "user" },
  };
}

async function sentenceStillGetsAnswered(latePlaceholder: boolean): Promise<void> {
  const { app, cwd } = await testbed();
  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });

  app.sessions.patch(row.id, { name: "重启之后那句话还要被答", nameSource: "user" });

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
  live.push({ content: "重启段第一句" });
  await firstEnded;
  expect(holding.calls).toBe(1);

  holding.holdNext = true;
  if (latePlaceholder) {
    gate.armed = true;
    gate.entered = false;
  }
  live.push({ content: "重启段第二句" });
  await (latePlaceholder
    ? until(() => gate.entered, "第二句那批消息进到 innerLoopStart 那一档钩子")
    : until(() => holding.calls === 2, "第二句那一轮请求到了模型那里"));

  const assistantsAtThirdPush = live.agent.messages.filter(
    (message) => message.role === "assistant",
  ).length;
  const third = live.push({ content: "重启段第三句" });
  if (latePlaceholder) gate.release();
  await until(() => holding.calls === 2, "第二句那一轮请求到了模型那里");

  await app.sessions.closeAll();

  const afterStop = rowsOf(app, row.id);
  const abortRow = afterStop.filter((message) => message.role === "assistant").at(-1);
  const stoppedThird = afterStop.find((message) => message.id === third.messageId);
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
  const after = rowsOf(app, row.id);
  expect(after.filter((message) => message.id === third.messageId).length).toBe(1);
  const at = after.findIndex((message) => message.id === third.messageId);
  const reply = after
    .slice(at + 1)
    .filter((message) => message.role === "assistant")
    .at(-1);
  expect(textOf(reply)).toBe(REPLY);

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

  it("末尾是工具结果：唤醒之后接着跑，工具那一轮不重开", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    app.sessions.patch(row.id, { name: "工具结果那个会话", nameSource: "user" });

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
    live.push({ content: "工具段那句话" });
    await until(
      () => live.agent.messages.some((message) => message.role === "tool"),
      "工具结果落进历史",
    );
    await until(() => held.entered, "工具之后那一趟请求进到 innerLoopStart 那一档钩子");

    const closing = app.sessions.closeAll();
    await until(() => live.agent.isInboxInputPaused, "停机已经把这个会话的输入闸关上（硬着陆了）");
    held.release();
    await closing;

    const afterStop = rowsOf(app, row.id);
    expect(afterStop.at(-1)?.role).toBe("tool");
    expect(holding.calls).toBe(1);

    const woken = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => woken.onTurnEnded(() => done()));
    await until(() => holding.calls === 2, "唤醒之后那一轮请求到了模型那里");
    await ended;

    expect(holding.roles.at(-1)?.at(-1)).toBe("tool");
    expect(holding.asked.at(-1)).toEqual(["工具段那句话"]);
    expect(textOf(rowsOf(app, row.id).at(-1))).toBe(REPLY);

    expect(rowsOf(app, row.id).filter((message) => message.role === "tool").length).toBe(1);
  }, 30_000);

  it("末尾是 assistant 定稿：唤醒之后不开新的一轮", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    app.sessions.patch(row.id, { name: "答完了就不再开一轮", nameSource: "user" });

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "定稿段那句话" });
    await ended;
    expect(holding.calls).toBe(1);
    await app.sessions.closeAll();
    expect(rowsOf(app, row.id).at(-1)?.status).toBe("completed");

    const rowsBeforeWake = rowsOf(app, row.id);
    const again = await app.sessions.wake(row.id);
    expect(again.id).toBe(row.id);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(holding.calls).toBe(1);
    expect(rowsOf(app, row.id).map((message) => message.id)).toEqual(
      rowsBeforeWake.map((message) => message.id),
    );
  }, 30_000);

  it("账上正文已在历史里的行被清掉，剩下的放回队列", async () => {
    const { app, cwd } = await testbed();
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    app.sessions.patch(row.id, { name: "账按 id 清", nameSource: "user" });

    app.store.sessionMessages.upsert(row.id, userRow("landed-1", "已经在历史里的那句话"));
    app.store.sessionInbox.insert(row.id, {
      id: "landed-1",
      content: "已经在历史里的那句话",
      createdAt: 1_700_000_000_000,
      priority: "high",
      source: { kind: "user" },
    });
    app.store.sessionInbox.insert(row.id, {
      id: "waiting-2",
      content: "还在账上等的那句话",
      createdAt: 1_700_000_001_000,
      priority: "high",
      source: { kind: "user" },
    });

    const live = await app.sessions.wake(row.id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await ended;

    expect(holding.asked.at(-1)).toEqual(["已经在历史里的那句话", "还在账上等的那句话"]);
    expect(rowsOf(app, row.id).filter((message) => message.id === "landed-1").length).toBe(1);
    expect(live.agent.messages.filter((message) => message.id === "waiting-2").length).toBe(1);

    expect(app.store.sessionInbox.listBySession(row.id).map((entry) => entry.id)).toEqual([
      "waiting-2",
    ]);
  }, 30_000);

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

    expect(rowsOf(app, row.id).filter((message) => message.id === sameId).length).toBe(1);
    expect(holding.asked.at(-1)).toEqual(["同一句话就一句"]);
    expect(live.agent.messages.filter((message) => message.id === sameId).length).toBe(1);
  }, 30_000);
});
