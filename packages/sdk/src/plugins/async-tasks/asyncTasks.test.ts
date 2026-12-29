import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Message, Model, ToolCallContext } from "@ai-zen/agents-core";
import type { Agent, ChatRequest, ModelDeclaration, Tool } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import {
  pathsUnder,
  tempDir,
  testSeed,
  until,
  seedCatalog,
  writeSettings,
} from "../../../test/bed.js";
import type { Candidates, Source } from "../workspace/Sources.js";
import { AsyncTasksPlugin } from "./index.js";
import { ASYNC_CANCEL_TOOL, ASYNC_EXEC_TOOL, ASYNC_TIMEOUT_TOOL } from "./names.js";
import type { AsyncTaskRow } from "./records.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

const TIMER_MS = 20;

const SLOW_MS = 150;

const GAVE_UP = "gave up";

const ARRIVED = "timer arrived";

function textOf(message: AgentNS.Message): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content.map((section) => (section.type === "text" ? section.text : "")).join("");
}

class PollingModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "polling";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  readonly requests: AgentNS.Message[][] = [];

  private budget = 4;

  async *run(request: ChatRequest, init?: { onopen?: () => void }): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();

    if (!request.tools.some((tool) => tool.function.name === ASYNC_EXEC_TOOL)) {
      yield { content: "no tools here" };
      return;
    }

    const messages = [...request.messages];
    this.requests.push(messages);

    if (messages.some((message) => textOf(message).includes("Time is up"))) {
      yield { content: ARRIVED };
      return;
    }
    if (this.budget <= 0) {
      yield { content: GAVE_UP };
      return;
    }
    this.budget -= 1;

    yield {
      tool_calls: [
        {
          type: "function",
          index: 0,
          id: `call-timer-${this.budget}`,
          function: { name: ASYNC_TIMEOUT_TOOL, arguments: JSON.stringify({ ms: TIMER_MS }) },
        },
      ],
    };
    yield {
      tool_calls: [
        {
          type: "function",
          index: 1,
          id: `call-slow-${this.budget}`,
          function: { name: "slow", arguments: "{}" },
        },
      ],
    };
  }

  protected formatBody(): unknown {
    throw new Error("PollingModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("PollingModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("PollingModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const slowTool: Tool = {
  name: "slow",
  description: "Blocks for a while: it stands in for a long tool call inside one answer.",
  parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
  async call(): Promise<string> {
    await new Promise((done) => setTimeout(done, SLOW_MS));
    return "slept";
  },
};

const slowSource: Source = {
  id: "test-slow",
  async discover(): Promise<void> {},
  candidates(): Candidates {
    return [{ name: slowTool.name, dimension: "tools", tool: slowTool }];
  },
  instantiate(ctx): readonly Tool[] {
    return ctx.names.includes(slowTool.name) ? [slowTool] : [];
  },
};

const POLLING_FAMILY = "test-polling";

function useModel(model: Model): void {
  MODEL_FAMILIES[POLLING_FAMILY] = function () {
    return model;
  } as unknown as new (input: EndpointModelOptions) => Model;
}

const POLLING_CONFIG = {
  version: 2,
  endpoints: [{ id: "polling", base_url: "http://127.0.0.1:1/v1", api_key: "async-tasks-test" }],
  text_models: [
    { id: "polling", endpoint_id: "polling", model_name: "polling", family: POLLING_FAMILY },
  ],
};

async function testbed(model: Model): Promise<{
  readonly root: string;
  readonly app: App;
  readonly cwd: string;

  readonly lines: string[];
}> {
  useModel(model);
  const root = await tempDir("agents-async-tasks-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Async tasks testbed",
      messages: [{ role: "system", content: "You are the async-tasks testbed assistant." }],
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: ["*"] },
        mcps: { allow: ["*"] },
      },
      custom: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }),
    "utf-8",
  );

  const lines: string[] = [];
  const push = (line: string): void => {
    lines.push(line);
  };
  await writeSettings(paths, JSON.stringify({ default_model: "polling" }));

  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    log: { info: push, warn: push, error: push },
    paths,

    seed: testSeed(),
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  await seedCatalog(paths, POLLING_CONFIG);

  app.use(new AsyncTasksPlugin());
  app.sources.register(slowSource);

  await app.start();
  opened.push({ root, app });
  return { root, app, cwd, lines };
}

async function wokenSession(app: App, cwd: string): Promise<string> {
  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
  await app.sessions.wake(row.id);
  return row.id;
}

async function agentOf(app: App, session_id: string): Promise<Agent> {
  const live = app.sessions.get(session_id);
  if (live === undefined) throw new Error(`会话 "${session_id}" 没有活物`);
  return (await live).agent;
}

async function toolOf(app: App, session_id: string, name: string): Promise<Tool> {
  const agent = await agentOf(app, session_id);
  const tool = agent.tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`这一段会话手上没有 "${name}" 这把工具`);
  return tool;
}

async function callTool(
  tool: Tool,
  agent: Agent,
  cwd: string,
  session_id: string,
  input: Record<string, unknown>,
): Promise<string> {
  const tool_call: AgentNS.ToolCall = {
    id: `call-${Math.random().toString(36).slice(2)}`,
    type: "function",
    function: { name: tool.name, arguments: JSON.stringify(input) },
  };
  const ctx = new ToolCallContext({
    agent,
    cwd,
    session_id,
    tool,
    tool_call: tool_call,
    result_message: Message.Tool(tool_call),
    signal: new AbortController().signal,
  });
  return String(await tool.call(input, ctx));
}

function watchTaskLists(app: App, session_id: string): AsyncTaskRow[][] {
  const lists: AsyncTaskRow[][] = [];
  void (async () => {
    for await (const frame of app.sessions.updatesOf(session_id)) {
      if (frame.update.sessionUpdate === "_async_tasks") lists.push(frame.update.tasks);
    }
  })();
  return lists;
}

describe("正在跑的任务清单随 session.update 公布（_async_tasks）", () => {
  it("订阅先拿到当前清单一版；开始一格、结束一格，每一变都公布；后订的也先拿到当前清单", async () => {
    const { app, cwd } = await testbed(new PollingModel());
    const session_id = await wokenSession(app, cwd);
    const agent = await agentOf(app, session_id);
    const timeout = await toolOf(app, session_id, ASYNC_TIMEOUT_TOOL);
    const exec = await toolOf(app, session_id, ASYNC_EXEC_TOOL);

    const lists = watchTaskLists(app, session_id);
    await until(() => lists.length > 0, "订阅一开始先发给当前清单");
    expect(lists[0]).toEqual([]);

    const timer = JSON.parse(
      await callTool(timeout, agent, cwd, session_id, { ms: 60_000, label: "等一会儿" }),
    ) as { task_id: string };
    await until(() => lists.length > 1, "定时器开始后公布新清单");
    expect(lists.at(-1)).toEqual([
      { kind: "timeout", task_id: timer.task_id, ms: 60_000, label: "等一会儿" },
    ]);

    const late = watchTaskLists(app, session_id);
    await until(() => late.length > 0, "后订的那条流也先拿到当前清单");
    expect(late[0]).toEqual(lists.at(-1));

    expect(app.asyncTasks.cancel(timer.task_id)).toBe(true);
    await until(() => lists.length > 2, "取消后公布清空后的清单");
    expect(lists.at(-1)).toEqual([]);

    const command = JSON.parse(
      await callTool(exec, agent, cwd, session_id, {
        command: "sleep 30",
        cwd: null,
        timeout: null,
      }),
    ) as { task_id: string };
    await until(() => lists.length > 3, "命令开始后公布新清单");
    expect(lists.at(-1)).toEqual([
      { kind: "exec", task_id: command.task_id, command: "sleep 30" },
    ]);

    expect(app.asyncTasks.cancel(command.task_id)).toBe(true);
    await until(
      () => !(lists.at(-1) ?? []).some((task) => task.task_id === command.task_id),
      "取消后那条命令从清单里消失",
    );
  }, 30_000);
});

describe("后台任务的结果投回会话", () => {
  it("定时器带标签：到点的那条消息原样带回来", async () => {
    const { app, cwd } = await testbed(new PollingModel());
    const session_id = await wokenSession(app, cwd);
    const agent = await agentOf(app, session_id);
    const tool = await toolOf(app, session_id, ASYNC_TIMEOUT_TOOL);

    const receipt = JSON.parse(
      await callTool(tool, agent, cwd, session_id, { ms: TIMER_MS, label: "回来看看那句" }),
    ) as { started: boolean; task_id: string; label?: string };
    expect(receipt.started).toBe(true);
    expect(receipt.label).toBe("回来看看那句");

    await until(
      () => agent.messages.some((message) => textOf(message).includes(receipt.task_id)),
      "定时器到点的那条消息进了历史",
    );
    const delivered = agent.messages.find((message) => textOf(message).includes(receipt.task_id))!;
    expect(textOf(delivered)).toContain('"label":"回来看看那句"');
    expect(textOf(delivered)).toContain(`"task_id":"${receipt.task_id}"`);

    const bare = JSON.parse(
      await callTool(tool, agent, cwd, session_id, { ms: TIMER_MS, label: null }),
    ) as Record<string, unknown>;
    expect(bare.label).toBeUndefined();
    expect(await callTool(tool, agent, cwd, session_id, { ms: TIMER_MS, label: 7 })).toContain(
      'async_timeout expects "label" to be a string when given',
    );
  }, 30_000);

  it("async_cancel：取消还在跑的定时器与命令，别人的任务与已经结束的任务不归它管", async () => {
    const { app, cwd } = await testbed(new PollingModel());
    const session_id = await wokenSession(app, cwd);
    const agent = await agentOf(app, session_id);
    const timeout = await toolOf(app, session_id, ASYNC_TIMEOUT_TOOL);
    const exec = await toolOf(app, session_id, ASYNC_EXEC_TOOL);
    const cancel = await toolOf(app, session_id, ASYNC_CANCEL_TOOL);

    const receipt = JSON.parse(
      await callTool(timeout, agent, cwd, session_id, { ms: 60_000, label: null }),
    ) as { task_id: string };

    const cancelled = JSON.parse(
      await callTool(cancel, agent, cwd, session_id, { task_id: receipt.task_id }),
    ) as { task_id: string; cancelled: boolean };
    expect(cancelled).toEqual({ task_id: receipt.task_id, cancelled: true });

    expect(
      JSON.parse(await callTool(cancel, agent, cwd, session_id, { task_id: receipt.task_id })),
    ).toEqual({ task_id: receipt.task_id, cancelled: false });

    const running = JSON.parse(
      await callTool(exec, agent, cwd, session_id, {
        command: "sleep 30",
        cwd: null,
        timeout: null,
      }),
    ) as { task_id: string };
    expect(
      JSON.parse(await callTool(cancel, agent, cwd, session_id, { task_id: running.task_id })),
    ).toEqual({ task_id: running.task_id, cancelled: true });

    const otherSession = await wokenSession(app, cwd);
    const theirs = JSON.parse(
      await callTool(timeout, agent, cwd, session_id, { ms: 60_000, label: null }),
    ) as { task_id: string };
    expect(
      JSON.parse(
        await callTool(cancel, await agentOf(app, otherSession), cwd, otherSession, {
          task_id: theirs.task_id,
        }),
      ),
    ).toEqual({ task_id: theirs.task_id, cancelled: false });
    expect(app.asyncTasks.cancel(theirs.task_id)).toBe(true);

    expect(await callTool(cancel, agent, cwd, session_id, { task_id: "" })).toContain(
      'async_cancel expects "task_id" to be a non-empty string',
    );
  }, 30_000);

  it("定时器的结果按「急」那一档回来：一次回答里堵着别的工具，它照样在下一个请求里就到", async () => {
    const model = new PollingModel();
    const { app, cwd } = await testbed(model);
    const session_id = await wokenSession(app, cwd);

    const live = app.sessions.get(session_id);
    if (live === undefined) throw new Error("会话没有活物");
    (await live).push({ content: "叫一次定时器，然后告诉我" });

    await until(
      () => model.requests.length >= 2,
      `模型发出第二次请求（第一次请求里它叫上了定时器与那把堵住的工具）`,
    );
    const second = model.requests[1]!;

    expect(second.some((message) => textOf(message).includes("Time is up"))).toBe(true);

    const agent = await agentOf(app, session_id);
    const delivered = agent.messages.find((message) => textOf(message).includes("Time is up"));
    expect(delivered?.source).toEqual({ kind: "tool", label: ASYNC_TIMEOUT_TOOL });
    expect(textOf(delivered as AgentNS.Message)).toContain(ASYNC_TIMEOUT_TOOL);

    await until(
      () => agent.messages.some((message) => textOf(message) === ARRIVED),
      `模型的最后一句是「${ARRIVED}」而不是「${GAVE_UP}」`,
    );
    expect(textOf(agent.messages[agent.messages.length - 1]!)).toBe(ARRIVED);
  }, 30_000);

  it("会话没了、结果才回来：丢掉并只记一行，不重试", async () => {
    const model = new PollingModel();
    const { app, cwd, lines } = await testbed(model);
    const session_id = await wokenSession(app, cwd);
    const agent = await agentOf(app, session_id);
    const tool = await toolOf(app, session_id, ASYNC_EXEC_TOOL);

    const receipt = JSON.parse(
      await callTool(tool, agent, cwd, session_id, {
        command: "sleep 5",
        cwd: null,
        timeout: null,
      }),
    ) as { started: boolean; task_id: string };
    expect(receipt.started).toBe(true);
    await (await app.sessions.get(session_id)!).killAndWait();

    await until(
      () => lines.some((line) => line.includes("result could not be delivered")),
      "日志上出现那一行「这条结果没送到」",
    );

    await new Promise((done) => setTimeout(done, 200));
    const dropped = lines.filter((line) => line.includes("result could not be delivered"));
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toContain(`[${ASYNC_EXEC_TOOL}]`);
    expect(dropped[0]).toContain(session_id);
  }, 30_000);
});
