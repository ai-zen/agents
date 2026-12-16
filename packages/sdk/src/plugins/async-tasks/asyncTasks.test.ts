/**
 * 后台任务的两条用例，一条一半：**结果真的回到会话**，以及**回不去时只记一行**。
 *
 * 为什么是这两条：这一块最容易做错、而错了没人发现的两处正是它们。
 *
 * 1. **投递那一步的优先级**。写成 `low` 的时候一切看起来都对 —— 消息确实进了会话，只是要被一串
 *    堵在工具上的等待挡在门外（内循环只在工具边界取 `high`，`core/Agent.ts` 的 `landHigh`）。
 *    所以这里不摆替身：真的起一段会话、真的让模型在一次回答里同时叫上「定时器」与「一个会堵住
 *    120 毫秒的工具」，然后要求模型在**下一次请求里就看见**那条定时器的消息（`ACCEPTANCE.md`
 *    2.16 / 6.26、PRD 4.1「投递分急缓两档」）。取低那一档时它要等这一批跑完，于是模型的下一次请求里
 *    没有它 —— 这条用例就红。
 * 2. **投不回去时的那一行**。会话已经被收掉、结果才回来，这时候重试、抛错、或者悄悄吞掉都不会有
 *    人发现（模型那一侧的对话早就结束了）。所以这里要求 stderr 上出现**一行**，而且只有一行。
 *
 * 台面是真的：真的 `App`、真的 `Sessions`、真的 `Session`（行 + 执行体），只有模型是进程内的
 * 一台替身 —— 它不连网，按「这一轮看见了什么」决定回什么，这正是「堵得住 / 堵不住」的判据所在。
 * 工程的目录与数据根各在临时目录里（`test/mcp.ts` 的同一份），收尾一起删。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Message, Model, ToolCallContext } from "@ai-zen/agents-core";
import type { Agent, ChatRequest, ModelDeclaration, Tool } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../models/registry.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, until, seedCatalog } from "../../../test/bed.js";
import type { Candidates, Source } from "../../workspace/Sources.js";
import { asyncTasks } from "./index.js";
import { ASYNC_EXEC_TOOL, ASYNC_TIMEOUT_TOOL } from "./names.js";

/** 那一段会话干活的目录、数据根：一个用例一份，`afterEach` 里删 */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    // 收会话（在途那一轮落成 abort）再删目录：先删目录的话，收尾那一步会往一个不存在的路径上写
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

/** 定时器排多久：比它长的是那个堵住的工具，见 {@link SLOW_MS} */
const TIMER_MS = 20;

/** 那个「堵在工具上」的等待：远长于 {@link TIMER_MS}，于是定时器一定是在它跑着的时候到点的 */
const SLOW_MS = 150;

/** 这一轮预算用完了还没有结果时模型说的那一句：它是「被堵住了」的判据 */
const GAVE_UP = "gave up";

/** 看见定时器的消息之后模型说的那一句 */
const ARRIVED = "timer arrived";

/** 一条消息里的正文（多模态时把文字段拼起来）：判据只读它 */
function textOf(message: AgentNS.Message): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content.map((section) => (section.type === "text" ? section.text : "")).join("");
}

/**
 * 一台进程内的模型：它按「这一轮看见了什么」决定回什么，于是**能不能被堵住**是它的行为，不是用例
 * 里的一句断言。
 *
 * 规则只有三条：
 * - 看见定时器的消息 → 说 {@link ARRIVED}（不再叫工具，这一批就此收口）；
 * - 预算里还剩一轮 → 叫上「定时器（只叫一次）」与那个堵住的工具；
 * - 预算用完 → 说 {@link GAVE_UP}。
 *
 * 预算存在是为了让「被堵住」有一个终点：取低那一档时模型永远看不见那条结果，这一条用例不该因此
 * 挂死，而应当读到一句说不通的答案 —— 那才是「做错了没人发现」的样子被戳破的地方。
 */
class PollingModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "polling";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  /** 这一段会话的每一次请求（那一趟起名跑的是另一台一次性执行体，它不带工具，见下面那一格） */
  readonly requests: AgentNS.Message[][] = [];
  /** 还剩几轮可以叫工具 */
  private budget = 4;

  async *run(request: ChatRequest, init?: { onopen?: () => void }): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    // 起名那一趟（`session/title.ts` 的 `draft`）不带工具，也不该被算成「这一段会话的一轮」：
    // 它那块台面是另一台一次性执行体，与后台任务这一块无关，交一句能当名字的话就够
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

    // 一次回答里两个工具：定时器（立刻返回）与那个堵住的等待。两者一起跑，于是定时器是在
    // 「这一轮还没跑完」的时候到点的 —— 结果要么在工具边界被取走，要么等到这一批结束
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

  // `run` 整段覆盖了，下面三格与 `post` 永远不会被调到 —— 交回一句说清的话，而不是一个空实现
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

/** 那个「堵住」的工具：它自己不产生任何消息，只让这一轮在工具上待一会儿 */
const slowTool: Tool = {
  name: "slow",
  description: "Blocks for a while: it stands in for a long tool call inside one answer.",
  parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
  async call(): Promise<string> {
    await new Promise((done) => setTimeout(done, SLOW_MS));
    return "slept";
  },
};

/** 只有那一个工具的来源：这一段会话手上除了后台任务那两把，就要这一把 */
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

/**
 * 用例登记的那一族（`models[].family` 指到这里）：`resolveModel` 按名字查表造模型，这是用例唯一一条
 * 「让这一段用某台指定的模型」的合法缝 —— 根上没有第二个口子（`AppDeps.model` 已经删了）。
 *
 * 造出来的是**用例手里那一台**：这一块有几条判据读它身上的 `requests`（「第二次请求里有什么」），
 * 换一个实例就什么都读不到。所以这一族是个构造器，把交进来的实例原样交回去。
 */
const POLLING_FAMILY = "test-polling";

function useModel(model: Model): void {
  MODEL_FAMILIES[POLLING_FAMILY] = function () {
    return model;
  } as unknown as new (input: EndpointModelOptions) => Model;
}

/** 一份配置：一条端点 + 一条模型 + 全局默认，三级里第三级指着这一族 */
const POLLING_CONFIG = {
  version: 2,
  endpoints: [{ id: "polling", baseUrl: "http://127.0.0.1:1/v1", apiKey: "async-tasks-test" }],
  models: [
    { id: "polling", endpointId: "polling", modelName: "polling", family: POLLING_FAMILY },
  ],
};

/**
 * 一份台面：临时数据根 + 真装配起来的根，外加一条写好的定义。
 *
 * 定义里四维一律 `allow: ["*"]`：这一段会话要能看见后台任务那两把（权限那一道不过，模型手上就没有
 * 它们，这一块就什么都验不到）。模型由 `resolveModel` 按配置里那个 `family` 造，造出来的就是交进
 * 来的那一台替身。
 */
async function testbed(
  model: Model,
): Promise<{
  readonly root: string;
  readonly app: App;
  readonly cwd: string;
  /** 这一份台面的日志格收进去的那几行（`AppDeps.log` 那一格交的是收进数组的 sink） */
  readonly lines: string[];
}> {
  // 先把这一族登记上：`testbed` 建完会话就要解析模型，登记得在 `wake` 之前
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
        subagents: { allow: ["*"] },
      },
      custom: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    "utf-8",
  );

  // 日志去处交一个收进数组的 sink：这一块有一条判据数的是「只记一行」，那一行从这里读
  const lines: string[] = [];
  const push = (line: string): void => {
    lines.push(line);
  };
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => POLLING_CONFIG, write: async () => {} },
    // 偏好那几格住在 `settings.json`（`TRD.md` §18.3）：全局默认模型是设置
    settings: { read: async () => JSON.stringify({ defaultModel: "polling" }), write: async () => {} },
    log: { warn: push, error: push },
    paths,
    // 出厂清单由用例自己交一份最小的（`testSeed`）：用例不依赖产品那份默认实现
    seed: testSeed(),
  });
  seedCatalog(app, POLLING_CONFIG);
  // 插件清单：这一块只装它自己，外加用例自己那把 `slow`（出厂的其余几颗与这一块无关）
  app.install(asyncTasks);
  app.sources.register(slowSource);
  // 配置与定义要读进来：模型走三级解析（第一、二级都在这一份里）。不调 `App.start()`：
  // 那一趟会顺着出厂清单把上面刚写好的定义重写一遍（`ensureDefaultAgent`）
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();
  opened.push({ root, app });
  return { root, app, cwd, lines };
}

/** 建一段会话并把它叫起来：建行、唤醒各一条口（与客户端走的那两条是同一对） */
async function wokenSession(app: App, cwd: string): Promise<string> {
  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  await app.sessions.wake(row.id);
  return row.id;
}

/** 那一段会话当前的执行体：不在就是这一段没起来，当场说清 */
async function agentOf(app: App, sessionId: string): Promise<Agent> {
  const live = app.sessions.get(sessionId);
  if (live === undefined) throw new Error(`会话 "${sessionId}" 没有活物`);
  return (await live).agent;
}

/** 那一段会话手上的一把工具：不在就是装配错了，当场说清是哪一把 */
async function toolOf(app: App, sessionId: string, name: string): Promise<Tool> {
  const agent = await agentOf(app, sessionId);
  const tool = agent.tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`这一段会话手上没有 "${name}" 这把工具`);
  return tool;
}

/** 调一次工具：上下文那几格与内核在模型发起工具调用时造的是同一个形状 */
async function callTool(
  tool: Tool,
  agent: Agent,
  cwd: string,
  sessionId: string,
  input: Record<string, unknown>,
): Promise<string> {
  const toolCall: AgentNS.ToolCall = {
    id: `call-${Math.random().toString(36).slice(2)}`,
    type: "function",
    function: { name: tool.name, arguments: JSON.stringify(input) },
  };
  const ctx = new ToolCallContext({
    agent,
    cwd,
    sessionId,
    tool,
    tool_call: toolCall,
    resultMessage: Message.Tool(toolCall),
    signal: new AbortController().signal,
  });
  return String(await tool.call(input, ctx));
}

describe("后台任务的结果投回会话", () => {
  it("定时器的结果按「急」那一档回来：一次回答里堵着别的工具，它照样在下一个请求里就到", async () => {
    const model = new PollingModel();
    const { app, cwd } = await testbed(model);
    const sessionId = await wokenSession(app, cwd);

    // 用户说一句话：这一段会话开始跑，模型按 `PollingModel` 的规则叫上定时器与那把堵住的工具
    const live = app.sessions.get(sessionId);
    if (live === undefined) throw new Error("会话没有活物");
    (await live).push({ content: "叫一次定时器，然后告诉我" });

    // 判据一：模型最终说的是「看见了」，不是「等不到」
    await until(
      () => model.requests.length >= 2,
      `模型发出第二次请求（第一次请求里它叫上了定时器与那把堵住的工具）`,
    );
    const second = model.requests[1]!;
    // 判据二：**第二次请求里就有**那条定时器的消息。取低那一档时它要等这一批跑完才被看见，
    // 而这一批在模型手里一直没结束（它还在等结果），于是这一句会红
    expect(second.some((message) => textOf(message).includes("Time is up"))).toBe(true);

    // 判据三：会话的历史里那一条是「系统来源」的消息，带着工具名，一眼看得出是哪一次
    const agent = await agentOf(app, sessionId);
    const delivered = agent.messages.find((message) => textOf(message).includes("Time is up"));
    expect(delivered?.source).toEqual({ kind: "system", label: ASYNC_TIMEOUT_TOOL });
    expect(textOf(delivered as AgentNS.Message)).toContain(ASYNC_TIMEOUT_TOOL);

    // 判据四：这一段话收口在模型的答案上（没有「等不到」那一步）
    await until(
      () => agent.messages.some((message) => textOf(message) === ARRIVED),
      `模型的最后一句是「${ARRIVED}」而不是「${GAVE_UP}」`,
    );
    expect(textOf(agent.messages[agent.messages.length - 1]!)).toBe(ARRIVED);
  }, 30_000);

  it("会话没了、结果才回来：丢掉并只记一行，不重试", async () => {
    const model = new PollingModel();
    const { app, cwd, lines } = await testbed(model);
    const sessionId = await wokenSession(app, cwd);
    const agent = await agentOf(app, sessionId);
    const tool = await toolOf(app, sessionId, ASYNC_EXEC_TOOL);

    // 起一条会跑很久的命令，然后**在它跑着的时候**把这一段会话收掉：此后没有收件人
    const receipt = JSON.parse(
      await callTool(tool, agent, cwd, sessionId, {
        command: "sleep 5",
        cwd: null,
        timeout: null,
      }),
    ) as { started: boolean; taskId: string };
    expect(receipt.started).toBe(true);
    await (await app.sessions.get(sessionId)!).killAndWait();

    // 结果回来时投不回去：一行日志，说的是哪一把工具、哪一段会话
    await until(
      () => lines.some((line) => line.includes("result could not be delivered")),
      "日志上出现那一行「这条结果没送到」",
    );

    // 只记一行、不重试：再等一拍，条数还是 1
    await new Promise((done) => setTimeout(done, 200));
    const dropped = lines.filter((line) => line.includes("result could not be delivered"));
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toContain(`[${ASYNC_EXEC_TOOL}]`);
    expect(dropped[0]).toContain(sessionId);
  }, 30_000);
});
