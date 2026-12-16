/**
 * 内核工具轮自验：不经宿主、不过线，只把 `Agent` + `ChatCompletionsModel` + 一台假端点串起来跑。
 *
 * 两段：第一段让假端点先回一次工具调用、再回正文，看历史里那四条、第二次请求体里的工具声明与
 * 工具结果、以及工具拿到的 `cwd`；第二段让工具抛错，看错误折成一条工具结果、循环照样往下走。
 * 期望与实际都打出来，任何一条不过退出码 1。
 */
import { createServer } from "node:http";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { Agent, Message } from "../packages/core/dist/index.js";
import { pathsFor } from "../packages/sdk/dist/host/paths.js";
import { startFake } from "./fake.mjs";
import {
  App,
  ChatCompletionsModel,
  MemoryBlobs,
  MemoryStore,
  builtinTools,
  factoryDocuments,
  coreHandlers,
  guard,
  handoff,
  lastPromptTokens,
  mcp,
  peerSessions,
  skills,
  subAgents,
  userTools,
} from "../packages/sdk/dist/index.js";


/**
 * 这一次运行装哪些插件：与 `packages/host` 那一份清单同一组、同一序。
 * `App` 一个插件都不装（`TRD.md` §12：插件清单是产品决定），所以每一台宿主都得自己装。
 */
const HOST_PLUGINS = [
  builtinTools,
  userTools,
  skills,
  mcp,
  subAgents,
  peerSessions,
  handoff,
  guard,
];

/** 经会话那几组自己的一份数据根：路径只要是个绝对目录，库在内存里，不落盘 */
const TOOLS_ROOT = "/tmp/core-tools-root";
/**
 * 这一份数据根下的落点：一律从 `pathsFor` 取（这一代全在 `<数据根>/v2/` 下）。
 * 这套探针不落盘（库与字节都是内存那一份），要的只是「一个绝对目录 + 那一套位置」。
 */
const TOOLS_PATHS = pathsFor(TOOLS_ROOT);

const failures = [];
let checked = 0;

function check(name, ok, want, got) {
  checked += 1;
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failures.push(name);
  console.log(`FAIL ${name} want=${want} got=${got}`);
}

function describe(cause) {
  return cause instanceof Error ? cause.message : String(cause);
}

/** 一条消息的正文：这一笔只有文本块 */
function textOf(message) {
  // 读法适配：现内核的 `Message.content` 是「字符串 | 内容块数组 | 没有」（纯 tool_calls 的 assistant
  // 就没有正文），不再是 v4 那种「永远是内容块数组」。语义不变：只取文本块拼回去。
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}

/** 一次请求体里的消息，压成 `role` 与它带的工具那几格 */
function shapeOf(request) {
  const messages = request?.body?.messages;
  if (!Array.isArray(messages)) return [];
  return messages.map((message) => ({
    role: message.role,
    tool_calls: Array.isArray(message.tool_calls) ? message.tool_calls.length : 0,
    tool_call_id: message.tool_call_id ?? null,
  }));
}

const fakes = [];
/** 这一段要关掉的本地 http 服务：下载那一条用它们当端点 */
const servers = [];

/** 往一个文件写一份 JSON：目录不在就一起建出来 */
async function writeJson(file, value) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/** 一把只在脚本里存在的工具 */
function toolNamed(name, description) {
  return {
    name,
    description,
    parameters: { type: "object", properties: {} },
    call: async () => `${name} ran`,
    requires: undefined,
  };
}

/**
 * 一个只在脚本里存在的来源：报给定那几个候选，`instantiate` 只交回要的那几个名字。
 * 它把三次询问各记一笔，判据靠这些记录来看筛的顺序与实例化的名单。
 */
function makeSource(id, candidates) {
  const log = { discovered: [], instantiated: [] };
  return {
    id,
    log,
    // 这个来源报的那几个候选的名字：判据 24 要单独数「这一段自己报的候选」，不能把别处（内置来源）
    // 的候选一起数进来
    names: candidates.map((candidate) => candidate.name),
    discover: async (cwd) => {
      log.discovered.push(cwd);
    },
    candidates: ({ cwd, model }) => {
      log.listed = { cwd, input: model.input };
      return candidates;
    },
    instantiate: ({ names, allowed }) => {
      log.instantiated.push({ names: [...names], allowed });
      return names.map((name) => {
        const found = candidates.find((candidate) => candidate.name === name);
        return typeof found.tool === "function" ? found.tool() : found.tool;
      });
    },
  };
}

/** 这一条该失败：交回错误，没失败交回 undefined */
async function failureOf(call) {
  try {
    await call();
    return undefined;
  } catch (cause) {
    return cause;
  }
}

/** 等某一件事成立：每次探询现问一次，超时抛 */
async function until(predicate, what, ms = 15000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (predicate()) return;
    if (Date.now() >= deadline) throw new Error(`nothing met "${what}" within ${ms}ms`);
    await new Promise((resolveLater) => setTimeout(resolveLater, 20));
  }
}

/**
 * 某一把工具调用的那条 `role: tool` 消息（按 `tool_call_id` 认）：还没建出来时是 `undefined`。
 * 判据 30/42 用它替代 v4 那种「历史正好第 N 条」的读法（见那两条的注释）。
 */
function toolMessageOf(agent, toolCallId) {
  return agent.messages.find(
    (message) => message.role === "tool" && message.tool_call_id === toolCallId,
  );
}

/** 这一把工具收场了没有：那条 tool 消息已经在历史里，且 `status` 不再停在 `pending`（定型之后是 completed / abort） */
function toolSettled(agent, toolCallId) {
  const message = toolMessageOf(agent, toolCallId);
  return message !== undefined && message.status !== "pending";
}

/**
 * 模型收到的正文是不是「未知工具」那句话。
 * 判据 31/49 用它替代 v4 的 `includes("no such tool")`：字面从英文短语换成了内核现文案
 * 「未知工具: X，没有找到对应的工具实现。」，测的是同一件事（点不到的名字以「没有这个工具」回给模型）。
 */
function isUnknownToolSentence(text) {
  return String(text).includes("未知工具") && String(text).includes("没有找到对应的工具实现");
}

try {
  // ── 第一段：模型要调一次工具，工具照做，模型再接着说
  const calls = [];
  const echoFile = {
    name: "echo_file",
    description: "Report what this tool was asked to read, and where it ran",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "The file to report on" } },
      required: ["path"],
    },
    call: async (input, ctx) => {
      calls.push({ input, cwd: ctx.cwd });
      return `read ${input.path} from ${ctx.cwd}`;
    },
  };

  const happy = await startFake({
    port: 0,
    replies: [
      { toolCalls: [{ id: "call-1", name: "echo_file", arguments: '{"path":"README.md"}' }] },
      { content: "看完了，这是个自验脚本。" },
    ],
  });
  fakes.push(happy);
  const model = new ChatCompletionsModel({
    id: "fake-model",
    declaration: { input: ["text"], tools: true },
    baseUrl: happy.url,
    apiKey: "core-tools",
  });

  const agent = new Agent({ model, tools: [echoFile], lifetime: "one-shot" });
  // 投递口径：现内核没有 `push()`，一次性 agent 的唯一投递口就是 `runOnce(input)`
  // （原来的「push 一条 Message + runOnce()」合成一句，正文原样给内容块）
  const history = await agent.runOnce([{ type: "text", text: "看看 README" }]);
  console.log(
    `history -> ${JSON.stringify(history.map((message) => ({ role: message.role, text: textOf(message), tool_calls: message.tool_calls, tool_call_id: message.tool_call_id })))}`,
  );

  check(
    "1 历史依次是 user → 带 tool_calls 的 assistant → role: tool → assistant 正文",
    history.length === 4 &&
      history[0]?.role === "user" &&
      history[1]?.role === "assistant" &&
      (history[1].tool_calls?.length ?? 0) === 1 &&
      history[2]?.role === "tool" &&
      history[3]?.role === "assistant" &&
      textOf(history[3]) === "看完了，这是个自验脚本。",
    'four messages: user, assistant with one tool_call, tool, assistant with "看完了，这是个自验脚本。"',
    JSON.stringify(history.map((message) => message.role)),
  );

  const call = history[1]?.tool_calls?.[0];
  check(
    '2 拼回来的那次调用是 `echo_file`，参数逐字等于分三片发出去的那一串，id 是 "call-1"',
    call?.function?.name === "echo_file" &&
      call.function.arguments === '{"path":"README.md"}' &&
      call.id === "call-1",
    'name "echo_file", arguments {"path":"README.md"}, id "call-1"',
    JSON.stringify(call),
  );

  const toolMessage = history[2];
  check(
    '3 那条 role: "tool" 的正文带着工具拿到的参数，tool_call_id 与调用的 id 对得上',
    textOf(toolMessage).startsWith("read README.md from ") && toolMessage.tool_call_id === "call-1",
    'a tool message starting with "read README.md from " and tool_call_id "call-1"',
    JSON.stringify({ text: textOf(toolMessage), tool_call_id: toolMessage.tool_call_id }),
  );

  check(
    "4 不经会话造出来的执行体（不传 `context`）：假工具收到的 cwd 仍是进程 cwd —— 这是兜底那一条",
    calls.length === 1 && calls[0].cwd === process.cwd(),
    `cwd "${process.cwd()}"`,
    JSON.stringify(calls),
  );

  const second = happy.requests[1];
  const declared = second?.body?.tools?.[0];
  check(
    "5 第二次请求体里带着 tools：名字、说明与 parameters 都在，参数 schema 原样没动",
    happy.requests.length === 2 &&
      declared?.type === "function" &&
      declared.function?.name === "echo_file" &&
      declared.function?.description === echoFile.description &&
      JSON.stringify(declared.function?.parameters) === JSON.stringify(echoFile.parameters),
    "one tool named echo_file with its description and parameters",
    JSON.stringify(declared),
  );

  const secondMessages = shapeOf(second);
  check(
    '6 第二次请求体的历史里有 role: "tool" 的那条，带 tool_call_id；assistant 那条带 tool_calls',
    secondMessages.length === 3 &&
      secondMessages[1]?.role === "assistant" &&
      secondMessages[1].tool_calls === 1 &&
      secondMessages[2]?.role === "tool" &&
      secondMessages[2].tool_call_id === "call-1",
    'assistant with one tool_call then a tool message carrying "call-1"',
    JSON.stringify(secondMessages),
  );

  check(
    "7 第一次请求体里也带着 tools：声明从第一轮就交给模型，不是等到它先开口",
    JSON.stringify(happy.requests[0]?.body?.tools ?? []) ===
      JSON.stringify(second?.body?.tools ?? []) &&
      Array.isArray(happy.requests[0]?.body?.tools) &&
      happy.requests[0].body.tools.length === 1,
    "the same one tool declared in the first request",
    JSON.stringify(happy.requests[0]?.body?.tools),
  );

  // ── 第二段：工具抛错，循环照旧往下走
  const failing = {
    name: "explode",
    description: "Fail on purpose",
    parameters: { type: "object", properties: {} },
    call: async () => {
      throw new Error("boom from the tool");
    },
  };

  const broken = await startFake({
    port: 0,
    replies: [
      { toolCalls: [{ id: "call-2", name: "explode", arguments: "{}" }] },
      { content: "工具坏了，我换个说法。" },
    ],
  });
  fakes.push(broken);
  const brokenModel = new ChatCompletionsModel({
    id: "fake-model",
    declaration: { input: ["text"], tools: true },
    baseUrl: broken.url,
    apiKey: "core-tools",
  });

  const brokenAgent = new Agent({ model: brokenModel, tools: [failing], lifetime: "one-shot" });
  const brokenHistory = await brokenAgent.runOnce([{ type: "text", text: "试试那个会炸的工具" }]);
  console.log(
    `history (tool failed) -> ${JSON.stringify(brokenHistory.map((message) => ({ role: message.role, text: textOf(message) })))}`,
  );

  const failedTool = brokenHistory.find((message) => message.role === "tool");
  check(
    '8 工具抛错折成一条 role: "tool" 的消息，正文是那句错误句子，tool_call_id 与调用对得上',
    failedTool !== undefined &&
      failedTool.tool_call_id === "call-2" &&
      textOf(failedTool).includes("boom from the tool"),
    'a tool message carrying "boom from the tool" with tool_call_id "call-2"',
    JSON.stringify({
      text: failedTool === undefined ? null : textOf(failedTool),
      tool_call_id: failedTool?.tool_call_id,
    }),
  );

  check(
    "9 工具坏了不中断这一轮：假端点被请求了两次，最后一条是模型的正文",
    broken.requests.length === 2 &&
      brokenHistory.at(-1)?.role === "assistant" &&
      textOf(brokenHistory.at(-1)) === "工具坏了，我换个说法。",
    'two requests and a last assistant message carrying "工具坏了，我换个说法。"',
    `${broken.requests.length} requests, last ${JSON.stringify(brokenHistory.at(-1)?.role)}`,
  );

  // ── 第四段：一条回话里两把工具，一起跑、按 tool_calls 的顺序写回
  const spans = [];
  const slow = {
    name: "slow_step",
    description: "Wait a little and report which one it was",
    parameters: { type: "object", properties: { tag: { type: "string" } } },
    call: async (input) => {
      const startedAt = Date.now();
      // 先发的那把慢、后发的那把快：完成顺序与 tool_calls 顺序反过来，写回的次序才可考
      await new Promise((resolveLater) =>
        setTimeout(resolveLater, input.tag === "first" ? 200 : 20),
      );
      spans.push({ tag: input.tag, startedAt, endedAt: Date.now() });
      return `done ${input.tag}`;
    },
  };

  const parallelFake = await startFake({
    port: 0,
    replies: [
      {
        toolCalls: [
          { id: "call-a", name: "slow_step", arguments: '{"tag":"first"}' },
          { id: "call-b", name: "slow_step", arguments: '{"tag":"second"}' },
        ],
      },
      { content: "两把都跑完了。" },
    ],
  });
  fakes.push(parallelFake);
  const parallelAgent = new Agent({
    model: new ChatCompletionsModel({
      id: "fake-model",
      declaration: { input: ["text"], tools: true },
      baseUrl: parallelFake.url,
      apiKey: "core-tools",
    }),
    tools: [slow],
    lifetime: "one-shot",
  });
  const parallelHistory = await parallelAgent.runOnce([{ type: "text", text: "两把一起跑" }]);
  const toolTexts = parallelHistory.filter((message) => message.role === "tool").map(textOf);
  console.log(`spans -> ${JSON.stringify(spans)}, tool messages -> ${JSON.stringify(toolTexts)}`);

  const overlapped =
    spans.length === 2 &&
    spans.some((one, at) =>
      spans
        .slice(at + 1)
        .every((other) => one.startedAt < other.endedAt && other.startedAt < one.endedAt),
    );
  check(
    "10 同一条回话里的两把工具一起跑（两段时间重叠），而写回历史仍按 tool_calls 的顺序：先慢的那把在前",
    overlapped &&
      toolTexts.length === 2 &&
      toolTexts[0] === "done first" &&
      toolTexts[1] === "done second",
    'two overlapping spans and tool messages "done first" then "done second"',
    `${JSON.stringify(spans)} and ${JSON.stringify(toolTexts)}`,
  );

  const wireCall = parallelFake.requests[1]?.body?.messages?.[1]?.tool_calls?.[0];
  check(
    "11 出网的工具调用只有 id、type、function 三格：`index` 是拼装用的本地格，一个字节都不出去",
    wireCall !== undefined &&
      JSON.stringify(Object.keys(wireCall).sort()) === JSON.stringify(["function", "id", "type"]) &&
      JSON.stringify(Object.keys(wireCall.function ?? {}).sort()) ===
        JSON.stringify(["arguments", "name"]),
    'keys ["function", "id", "type"] and function keys ["arguments", "name"]',
    JSON.stringify(wireCall),
  );

  // ── 第三段：没有工具调用的一轮不该多请求
  const plainFake = await startFake({ port: 0, reply: { content: "就这一句。" } });
  fakes.push(plainFake);
  const plainAgent = new Agent({
    model: new ChatCompletionsModel({
      id: "fake-model",
      declaration: { input: ["text"], tools: true },
      baseUrl: plainFake.url,
      apiKey: "core-tools",
    }),
    tools: [echoFile],
    lifetime: "one-shot",
  });
  const plainHistory = await plainAgent.runOnce([{ type: "text", text: "说一句" }]);
  check(
    "12 回话里没有工具调用就收尾：只请求了一次，历史两条，tools 照样交上去",
    plainFake.requests.length === 1 &&
      plainHistory.length === 2 &&
      Array.isArray(plainFake.requests[0]?.body?.tools),
    "one request and two messages",
    `${plainFake.requests.length} requests, ${plainHistory.length} messages`,
  );
  // ── 第五段：经会话造出来的执行体，工具拿到的目录是项目行的那一个
  const toolCall = (id) => ({
    toolCalls: [{ id, name: "where_am_i", arguments: "{}" }],
  });
  const fakeA = await startFake({
    port: 0,
    replies: [
      toolCall("x-1"),
      { content: "在 x 里跑完了" },
      toolCall("z-1"),
      { content: "在兜底目录里跑完了" },
    ],
  });
  const fakeB = await startFake({
    port: 0,
    replies: [toolCall("y-1"), { content: "在 y 里跑完了" }],
  });
  fakes.push(fakeA, fakeB);

  const DIR_X = resolve(TOOLS_ROOT, "proj-x");
  const DIR_Y = resolve(TOOLS_ROOT, "proj-y");
  await mkdir(DIR_X, { recursive: true });
  await mkdir(DIR_Y, { recursive: true });

  const seen = [];
  const whereAmI = {
    name: "where_am_i",
    description: "Report the working directory and the session this tool was handed",
    parameters: { type: "object", properties: {} },
    call: async (_input, ctx) => {
      seen.push({ cwd: ctx.cwd, sessionId: ctx.sessionId ?? null });
      return `here ${ctx.cwd}`;
    },
  };

  // 工具从装配来：先有一条放行它的定义，再有一个报它的来源
  const AGENTS_DIR = TOOLS_PATHS.agentsDir;
  const ALLOW_ALL = {
    allow: { tools: ["*"], skills: ["*"], subagents: ["*"], mcps: ["*"] },
  };
  await writeJson(resolve(AGENTS_DIR, "echoer.json"), {
    version: 2,
    id: "echoer",
    name: "Echoer",
    modelId: "model-a",
    permissions: ALLOW_ALL,
  });

  const configDocument = {
    version: 2,
    endpoints: [
      { id: "endpoint-a", name: "A", apiKey: "k", baseUrl: fakeA.url, description: "" },
      { id: "endpoint-b", name: "B", apiKey: "k", baseUrl: fakeB.url, description: "" },
    ],
    models: [
      {
        id: "model-a",
        name: "A",
        endpointId: "endpoint-a",
        modelName: "fake-model",
        family: "chat-completions",
      },
      {
        id: "model-b",
        name: "B",
        endpointId: "endpoint-b",
        modelName: "fake-model",
        family: "chat-completions",
      },
    ],
    defaultModel: "model-a",
    imageModels: [],
    defaultImageModel: "",
    defaultAgent: "default",
    defaultMigrationModel: "model-a",
    autoTitle: true,
    autoRefreshTools: "inner-loop-start",
    maxToolOutput: 32768,
    abortedMessageStrategy: "keep",
    abortedToolRoundStrategy: "fill",
    language: "zh",
  };

  const app = new App({
    // 出厂清单是装配方交进来的（TRD.md §12）：这一份默认实现由 SDK 包根导出
    seed: { ...factoryDocuments(), config: configDocument },
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    paths: {
      ...TOOLS_PATHS,
      agentsDir: AGENTS_DIR,
    },
  });
  for (const plugin of HOST_PLUGINS) app.install(plugin);
  const whereSource = makeSource("where", [
    { name: "where_am_i", dimension: "tools", tool: whereAmI },
  ]);
  app.sources.register(whereSource);
  await app.start();

  const workspaceX = app.workspaces.ensure(DIR_X);
  const workspaceY = app.workspaces.ensure(DIR_Y);

  // 自己起个名字：自动起名会在第一轮之后另发一次请求，按序回复的那几个假端点会被搅乱
  const bornX = app.sessions.create({ workspaceId: workspaceX.id, agentId: "echoer" });
  app.sessions.patch(bornX.id, { name: "proj-x 的那一段", nameSource: "user" });
  const sessionX = await app.sessions.wake(bornX.id);

  const bornY = app.sessions.create({ workspaceId: workspaceY.id, agentId: "echoer" });
  await app.sessions.setModel(bornY.id, { modelId: "model-b" });
  app.sessions.patch(bornY.id, { name: "proj-y 的那一段", nameSource: "user" });
  const sessionY = await app.sessions.wake(bornY.id);

  // 两段同时投：目录要是按会话取的，这两把工具就该各拿各的
  sessionX.push({ content: "你在哪个目录" });
  sessionY.push({ content: "你在哪个目录" });
  await until(
    () => sessionX.agent.messages.length === 4 && sessionY.agent.messages.length === 4,
    "both sessions to finish their tool round",
  );
  console.log(`tool calls by session -> ${JSON.stringify(seen)}`);

  const bySession = new Map(seen.map((call) => [call.sessionId, call]));
  check(
    "13 经会话造出来的执行体：工具拿到的 cwd 是它挂的那个项目行的绝对路径，不是进程 cwd",
    bySession.get(bornX.id)?.cwd === DIR_X && DIR_X !== process.cwd(),
    `cwd "${DIR_X}"`,
    JSON.stringify(seen),
  );

  check(
    "14 两段会话挂在两个项目上、同时投递：各自拿到各自的目录（这一格按会话取，不是进程级）",
    bySession.get(bornX.id)?.cwd === DIR_X && bySession.get(bornY.id)?.cwd === DIR_Y,
    `"${DIR_X}" and "${DIR_Y}"`,
    JSON.stringify(seen),
  );

  check(
    "15 sessionId 也一并进了上下文：与建会话交回的那个 id 逐字相同",
    bySession.get(bornX.id)?.sessionId === bornX.id &&
      bySession.get(bornY.id)?.sessionId === bornY.id,
    `"${bornX.id}" and "${bornY.id}"`,
    JSON.stringify(seen),
  );

  // 会话行指不到项目：装配要项目行上的目录，没有那一行就装不出这一段的任何能力
  const orphan = app.sessions.create({ workspaceId: workspaceX.id, agentId: "echoer" });
  app.store.sessions.put({ ...orphan, workspaceId: "00000000-0000-4000-8000-000000000000" });
  const orphanWake = await failureOf(() => app.sessions.wake(orphan.id));
  check(
    "16 会话行指不到项目时唤醒被拒（workspace-missing）：装配要那一行的目录，装不出来就不造执行体",
    orphanWake !== undefined &&
      orphanWake.code === "workspace-missing" &&
      app.sessions.get(orphan.id) === undefined,
    'a "workspace-missing" failure and no live object left behind',
    orphanWake === undefined ? "no error, the session woke" : JSON.stringify(orphanWake.code),
  );

  // ── 第六段：来源、三道筛与装配结果
  const ASSEMBLY_AGENTS_DIR = resolve(TOOLS_PATHS.generationDir, "agents-assembly");
  await writeJson(resolve(ASSEMBLY_AGENTS_DIR, "allow-all.json"), {
    version: 2,
    id: "allow-all",
    name: "Allow All",
    modelId: "model-a",
    permissions: ALLOW_ALL,
  });
  // 没有 permissions 那一格：缺席等于一个都不放行
  await writeJson(resolve(ASSEMBLY_AGENTS_DIR, "bare.json"), {
    version: 2,
    id: "bare",
    name: "Bare",
    modelId: "model-a",
  });

  const alpha = makeSource("alpha", [
    { name: "alpha.one", dimension: "tools", tool: toolNamed("alpha.one", "from alpha") },
    { name: "alpha.two", dimension: "tools", tool: toolNamed("alpha.two", "from alpha") },
    {
      name: "alpha.needs-missing-domain",
      dimension: "tools",
      tool: toolNamed("alpha.needs-missing-domain", "from alpha"),
      // `images` 是还没搬进来的那个域：素材域已经在了，拿它当「缺一格」的例子已经不成立
      requires: "images",
    },
    {
      name: "alpha.needs-image",
      dimension: "tools",
      tool: toolNamed("alpha.needs-image", "from alpha"),
      requiresModelInput: "image",
    },
    {
      name: "alpha.both",
      dimension: "tools",
      tool: toolNamed("alpha.both", "from alpha"),
      requires: "images",
    },
    { name: "shared", dimension: "tools", tool: toolNamed("shared", "from alpha") },
  ]);
  const beta = makeSource("beta", [
    { name: "create_session", dimension: "tools", tool: toolNamed("create_session", "from beta") },
    { name: "shared", dimension: "tools", tool: toolNamed("shared", "from beta") },
    { name: "beta.skill", dimension: "skills", tool: toolNamed("beta.skill", "from beta") },
  ]);

  const assemblyApp = new App({
    // 出厂清单是装配方交进来的（TRD.md §12）：这一份默认实现由 SDK 包根导出
    seed: { ...factoryDocuments(), config: configDocument },
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    paths: {
      ...TOOLS_PATHS,
      agentsDir: ASSEMBLY_AGENTS_DIR,
      subAgentsDir: resolve(TOOLS_PATHS.generationDir, "assembly-sub-agents"),
    },
  });
  for (const plugin of HOST_PLUGINS) assemblyApp.install(plugin);
  assemblyApp.sources.register(alpha);
  assemblyApp.sources.register(beta);
  await assemblyApp.start();

  const assemblyWorkspace = await assemblyApp.workspaces.open(
    assemblyApp.workspaces.ensure(DIR_X).id,
  );
  const TEXT_MODEL = { input: ["text"], tools: true };
  const TEXT_IMAGE_MODEL = { input: ["text", "image"], tools: true };
  const toolsOnly = (names) => ({
    allow: { tools: names, skills: [], subagents: [], mcps: [] },
  });

  const assembled = assemblyWorkspace.assembly({
    model: TEXT_MODEL,
    permissions: ALLOW_ALL,
    shape: "human",
  });
  console.log(
    `assembly (human) -> ${JSON.stringify({ tools: assembled.tools.map((tool) => tool.name), allowed: assembled.allowed, report: assembled.report })}`,
  );

  const needsDomain = assembled.report.find((entry) => entry.name === "alpha.needs-missing-domain");
  const needsImage = assembled.report.find((entry) => entry.name === "alpha.needs-image");
  check(
    '17 可用性那一趟：要一个这台宿主没有的域（images）的候选是 missing-domain，模型收不了图的候选是 model-input（needs 是 "image"）',
    needsDomain?.why === "missing-domain" &&
      needsDomain.domain === "images" &&
      needsImage?.why === "model-input" &&
      needsImage.needs === "image",
    'missing-domain "images" and model-input "image"',
    JSON.stringify({ needsDomain, needsImage }),
  );

  const allowedOne = assemblyWorkspace.assembly({
    model: TEXT_IMAGE_MODEL,
    permissions: toolsOnly(["alpha.one"]),
    shape: "human",
  });
  const denied = assemblyWorkspace.assembly({
    model: TEXT_IMAGE_MODEL,
    permissions: { deny: { tools: ["alpha.one"], skills: [], subagents: [], mcps: [] } },
    shape: "human",
  });
  const notAllowedTwo = allowedOne.report.find((entry) => entry.name === "alpha.two");
  const deniedOne = denied.report.find((entry) => entry.name === "alpha.one");
  check(
    '18 权限那一趟：allow 名单里没写的名字是 not-allowed（dimension 是 "tools"），deny 名单里写了的名字是 denied',
    notAllowedTwo?.why === "not-allowed" &&
      notAllowedTwo.dimension === "tools" &&
      deniedOne?.why === "denied" &&
      deniedOne.dimension === "tools",
    'not-allowed "tools" and denied "tools"',
    JSON.stringify({ notAllowedTwo, deniedOne }),
  );

  const bothScreens = assemblyWorkspace.assembly({
    model: TEXT_IMAGE_MODEL,
    permissions: { deny: { tools: ["alpha.both"], skills: [], subagents: [], mcps: [] } },
    shape: "human",
  });
  const both = bothScreens.report.filter((entry) => entry.name === "alpha.both");
  check(
    "19 同一件事两个判词：本来就用不了又被禁止的候选，报告里只有一条 missing-domain（可用性排在权限前面）",
    both.length === 1 && both[0].why === "missing-domain",
    "exactly one missing-domain",
    JSON.stringify(both),
  );

  const oneShot = assemblyWorkspace.assembly({
    model: TEXT_IMAGE_MODEL,
    permissions: ALLOW_ALL,
    shape: "one-shot",
  });
  const excluded = oneShot.report.find((entry) => entry.name === "create_session");
  check(
    '20 形态那一趟：一次 one-shot 装配里，名单上的名字拒因为 excluded，by 是 "one-shot"',
    excluded?.why === "excluded" && excluded.by === "one-shot",
    'excluded "one-shot"',
    JSON.stringify(excluded),
  );

  const sharedTool = assembled.tools.find((tool) => tool.name === "shared");
  check(
    "21 去重方向：alpha 与 beta 各报一个 shared，留下的是后注册的 beta 那一把",
    sharedTool?.description === "from beta",
    'the tool described "from beta"',
    JSON.stringify(sharedTool === undefined ? null : sharedTool.description),
  );

  // 这条判据说的还是「allowed 与 tools 同一趟算出来，两处不许漂」。它原来拿
  // `Object.values(allowed.allow).flat()`（四维全部）去比「装上的工具名」—— 那只在「除 tools 外的
  // 维度恰好都没有名字」时才成立，而 `allowed` 是按维统计的
  // （`packages/sdk/src/workspace/Assembly.ts` 的 `allowed[candidate.dimension].push(...)`）：
  // 出厂播下的两条 MCP 让 `mcps` 维有了名字（那是服务器名，装上的是 `load_mcp` / `call_mcp_tool`
  // 两台入口工具，名字与它不同一档），四维全比就把那两个服务器名也算成了工具名。
  //
  // 两处的对应关系是**按维**的，所以判据也按维写，写成两条包含：
  //   - 工具维放行的每个名字，都有一把同名的工具装上（「说放行了、没人装上」是红）；
  //   - 装上的每一把工具，名字都在某一维里放过行（「装上了、名单里查不到」也是红 —— 本脚本的
  //     `beta.skill` 走 skills 维，装上来的同样是一把工具，所以这一头不能只查 tools 维）。
  // 判据的强度与原意一样（两处逐名对得上），只是不再附带「别的维都为空」那个从来没保证过的前提。
  const allowedByDimension = assembled.allowed.allow;
  const allowedNames = Object.values(allowedByDimension).flat().sort();
  const allowedTools = [...allowedByDimension.tools].sort();
  const toolNames = assembled.tools.map((tool) => tool.name).sort();
  check(
    "22 allowed 与 tools 同一趟：工具维放行的每个名字都有同名工具装上，装上的每把工具都在某一维里放行过",
    toolNames.length > 0 &&
      allowedTools.every((name) => toolNames.includes(name)) &&
      toolNames.every((name) => allowedNames.includes(name)),
    JSON.stringify({ tools: toolNames }),
    JSON.stringify({ allowedTools, allowedNames }),
  );

  const assemblySession = assemblyApp.sessions.create({
    workspaceId: assemblyWorkspace.id,
    agentId: "allow-all",
  });
  const handlers = coreHandlers(assemblyApp);
  const throughProcedure = await handlers["host.diagnostics"](
    { sessionId: assemblySession.id },
    { app: assemblyApp },
  );
  const direct = assemblyWorkspace.assembly({
    model: TEXT_MODEL,
    permissions: ALLOW_ALL,
    shape: "human",
  });
  console.log(`host.diagnostics -> ${JSON.stringify(throughProcedure.report)}`);
  check(
    "23 host.diagnostics 那条过程交回的 report 与直接装配的结果逐字相同（同一段会话），且里面有拒因",
    JSON.stringify(throughProcedure.report) === JSON.stringify(direct.report) &&
      throughProcedure.report.length > 0,
    JSON.stringify(direct.report),
    JSON.stringify(throughProcedure.report),
  );

  const bare = assemblyApp.definitions.get("bare");
  const bareAssembly = assemblyWorkspace.assembly({
    model: TEXT_IMAGE_MODEL,
    permissions: bare.permissions,
    shape: "human",
  });
  // 判据 24「没写 permissions 的定义：装配结果里一把工具都没有（DENY_ALL），能用的候选每一条都是
  // not-allowed」的机制改动：v4 里这一段报的候选只有脚本自己那两个来源（alpha / beta）的九个名字，
  // 数「not-allowed 有几条」等于数这一段自己的候选。现架构 `App` 构造时第一个登记 builtin 来源，
  // 那 23 把内置工具也在候选池里、也同样落到 not-allowed 上（29 = 23 + 6）。判据要测的行为一个字
  // 没变（「这一段定义自己报的那几个候选，能用的全被 not-allowed 拒掉」），所以把数限定在这两个
  // 来源报的名字上，而不是靠加减那个 23 凑出 6：名字少一个、或者有一条被别的判词放过去，照样红。
  const scriptCandidates = new Set([...alpha.names, ...beta.names]);
  const notAllowed = bareAssembly.report.filter(
    (entry) => entry.why === "not-allowed" && scriptCandidates.has(entry.name),
  );
  const unavailable = bareAssembly.report.filter(
    (entry) => entry.why === "missing-domain" || entry.why === "model-input",
  );
  console.log(
    `assembly (bare definition) -> ${JSON.stringify({ tools: bareAssembly.tools.length, report: bareAssembly.report })}`,
  );
  // 判据 24 里那个「二」变成「三」：`generate_image` 现在按 `TRD.md` §5.2 声明 `requires: "images"`，
  // 而这一份台面的配置里没有图片模型 —— 于是它从「来源那一侧悄悄滤掉、报告里一个字都没有」变成
  // 「装配那一道 `missing-domain` 拒因」（§5.3 的 report 本来就是为这一件事存在的）。装配结果一个工具
  // 都不变（`tools.length === 0` 那一格照旧），多出来的只是报告里那一行；判据要测的行为没变。
  check(
    "24 没写 permissions 的定义：装配结果里一把工具都没有（DENY_ALL），能用的候选每一条都是 not-allowed",
    bareAssembly.tools.length === 0 &&
      notAllowed.length === 6 &&
      unavailable.length === 3 &&
      bareAssembly.report.every(
        (entry) =>
          entry.why === "not-allowed" ||
          entry.why === "missing-domain" ||
          entry.why === "model-input",
      ),
    "no tool, six not-allowed and three availability rejections",
    JSON.stringify({
      tools: bareAssembly.tools.length,
      notAllowed: notAllowed.length,
      unavailable: unavailable.length,
    }),
  );

  // ── 第七段：内置来源（builtin）与它的第一批十把工具
  // 现场：一个真项目目录（三行的 README、一个子目录、一个 400 KiB 的大文件），十把工具从来源进来，
  // 每一段各造一套根与一个假端点，互不干扰
  const PROJECT = resolve(TOOLS_ROOT, "project");
  const README_TEXT = "# 项目说明\n\n第三行：这一份会被改写\n";
  const WRITTEN_TEXT = "改写后的第一行\n第二行\n第三行\n";
  await mkdir(resolve(PROJECT, "src"), { recursive: true });
  await writeFile(resolve(PROJECT, "README.md"), README_TEXT, "utf8");
  await writeFile(resolve(PROJECT, "src", "inner.txt"), "子目录里的一个文件\n", "utf8");
  // 四千行、每行一百来字节：字节数落在 400 KiB 那一档，任何一行都不该出现在警告里
  const bigLines = Array.from({ length: 4_000 }, (_, index) => `line ${index} `.padEnd(100, "x"));
  const bigFile = resolve(PROJECT, "big.txt");
  await writeFile(bigFile, bigLines.join("\n"), "utf8");
  const bigBytes = (await stat(bigFile)).size;

  const TOOL_DEFINITIONS = {
    "all-tools.json": {
      version: 2,
      id: "all-tools",
      name: "All Tools",
      modelId: "tools-model",
      permissions: { allow: { tools: ["*"], skills: [], subagents: [], mcps: [] } },
    },
    "read-only.json": {
      version: 2,
      id: "read-only",
      name: "Read Only",
      modelId: "tools-model",
      permissions: { allow: { tools: ["read"], skills: [], subagents: [], mcps: [] } },
    },
    // 第十二段那一条：guard 线压到 10，假端点回一次 21 tokens 的用量就撞线
    "guarded.json": {
      version: 2,
      id: "guarded",
      name: "Guarded",
      modelId: "tools-model",
      permissions: { allow: { tools: ["*"], skills: [], subagents: [], mcps: [] } },
      tokenThresholds: { handoff: 400_000, guard: 10 },
    },
  };

  /** 一套「一份配置 + 一个假端点 + 一份定义」：这一段里的每一步各造一套（`vision` 决定这一台模型收不收图） */
  async function toolApp(label, replies, options = {}) {
    const fake = await startFake({ port: 0, replies });
    fakes.push(fake);
    const agentsDir = resolve(TOOLS_PATHS.generationDir, `agents-${label}`);
    for (const [file, document] of Object.entries(TOOL_DEFINITIONS)) {
      await writeJson(resolve(agentsDir, file), document);
    }
    const app = new App({
      // 出厂清单是装配方交进来的（TRD.md §12）：这一份默认实现由 SDK 包根导出
      seed: {
        ...factoryDocuments(),
        config: {
          version: 2,
          endpoints: [
            {
              id: "tools-endpoint",
              name: "Tools",
              apiKey: "k",
              baseUrl: fake.url,
              description: "",
            },
          ],
          models: [
            {
              id: "tools-model",
              name: "Tools",
              endpointId: "tools-endpoint",
              modelName: "fake-model",
              family: "chat-completions",
              ...(options.vision === true ? { vision: true } : {}),
            },
          ],
          imageModels: [],
          defaultImageModel: "",
          defaultModel: "tools-model",
          defaultAgent: "default",
          defaultMigrationModel: "tools-model",
          autoTitle: true,
          autoRefreshTools: "inner-loop-start",
          maxToolOutput: 32768,
          abortedMessageStrategy: "keep",
          abortedToolRoundStrategy: "fill",
          language: "zh",
        },
      },
      store: new MemoryStore(),
      blobs: new MemoryBlobs(),
      paths: {
        ...TOOLS_PATHS,
        agentsDir,
        subAgentsDir: resolve(TOOLS_PATHS.generationDir, `sub-agents-${label}`),
      },
    });
  for (const plugin of HOST_PLUGINS) app.install(plugin);
    await app.start();
    // 内置工具由 `App` 构造第一个登记（`App.ts` 里 `this.sources.register(builtinSource(this))`），
    // 这里再登记一次会撞「来源重名：builtin」当场抛。
    return { app, fake };
  }

  /** 一段挂在这个项目上的会话：名字自己起，别让自动起名多花一次请求把按序回复搅乱 */
  async function openSession(app, agentId) {
    const workspace = app.workspaces.ensure(PROJECT);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId });
    app.sessions.patch(row.id, { name: `第七段 ${agentId}`, nameSource: "user" });
    return { id: row.id, session: await app.sessions.wake(row.id) };
  }

  /** 一次回话里要调的那几把：`[id, 工具名, 参数]` */
  const calling = (...calls) => ({
    toolCalls: calls.map(([id, name, args]) => ({
      id,
      name,
      arguments: JSON.stringify(args),
    })),
  });

  /**
   * 投一句、等历史长到该有的条数，交回模型在下一次请求里看到的那几条工具结果。
   * 只取最后一次用户消息之后的那几条：请求体带的是整段历史，前几轮的工具结果也在里面。
   */
  async function turn(fake, session, text, wantMessages) {
    const before = fake.requests.length;
    session.push({ content: text });
    await until(
      () => session.agent.messages.length === wantMessages,
      `a turn of ${wantMessages} messages`,
    );
    // 那一条 assistant 是先进历史、再发请求的：这一次请求落到假端点上可能还晚一拍。
    // 不等它，「最后那次请求」就还停在上一条上，读出来的工具结果是上一轮的
    await until(
      () =>
        fake.requests.length > before &&
        (fake.requests.at(-1)?.body?.messages?.length ?? 0) >= wantMessages - 1,
      "the last request to reach the fake endpoint",
    );
    const messages = fake.requests.at(-1)?.body?.messages ?? [];
    const from = messages.map((message) => message.role).lastIndexOf("user");
    return messages
      .slice(from + 1)
      .filter((message) => message.role === "tool")
      .map((message) => message.content);
  }

  // 第 1 条：`read` 拿到的正文与文件逐字相同，`cwd` 是那一段会话挂的项目目录
  const { app: readApp, fake: readFake } = await toolApp("read", [
    calling(["r-1", "read", { path: "README.md", range: null }], ["c-1", "cwd", {}]),
    { content: "读完了" },
  ]);
  const readRun = await openSession(readApp, "all-tools");
  const readOutputs = await turn(readFake, readRun.session, "把 README 读一遍", 5);
  check(
    "25 经一段真会话调 read：交回给模型的正文逐字等于文件内容；同一轮里 cwd 交回的是这个项目目录",
    readOutputs[0] === README_TEXT && readOutputs[1] === PROJECT && PROJECT !== process.cwd(),
    JSON.stringify({ read: README_TEXT, cwd: PROJECT }),
    JSON.stringify(readOutputs),
  );

  // 第 2 条：超过 300 KiB 只警告、不截断，并指路 range
  const { app: bigApp, fake: bigFake } = await toolApp("big", [
    calling(["b-1", "read", { path: "big.txt", range: null }]),
    { content: "太大了" },
  ]);
  const bigRun = await openSession(bigApp, "all-tools");
  const bigOutputs = await turn(bigFake, bigRun.session, "读那个大文件", 4);
  const bigAnswer = bigOutputs[0] ?? "";
  console.log(`read (400 KiB) -> ${JSON.stringify(bigAnswer)}`);
  check(
    "26 超过 300 KiB 只警告不截断：正文说清是多少字节、指路 range，且一份 400 KiB 的正文没有灌回上下文",
    bigAnswer.includes("too large") &&
      bigAnswer.includes(String(bigBytes)) &&
      bigAnswer.includes("range") &&
      bigAnswer.includes("inspect_file") &&
      !bigAnswer.includes("line 0 ") &&
      bigAnswer.length < 1_024,
    `a warning naming ${bigBytes} bytes and range, under 1024 characters`,
    `${bigAnswer.length} characters: ${JSON.stringify(bigAnswer.slice(0, 200))}`,
  );

  // 第 3 条：`ls` 列得出子目录；`glob` 的基目录不存在时报错，不回一个空表
  const { app: listApp, fake: listFake } = await toolApp("list", [
    calling(
      ["l-1", "ls", { path: "." }],
      ["g-1", "glob", { pattern: "**/*.txt", path: "no-such-dir", exclude: null }],
    ),
    { content: "列完了" },
  ]);
  const listRun = await openSession(listApp, "all-tools");
  const listOutputs = await turn(listFake, listRun.session, "看看目录里有什么", 5);
  const listedEntries = JSON.parse(listOutputs[0] ?? "null");
  check(
    "27 ls 列得出子目录；glob 的基目录不存在时交回一句错误（不是空表）",
    Array.isArray(listedEntries) &&
      listedEntries.includes("src") &&
      listedEntries.includes("README.md") &&
      (listOutputs[1] ?? "").startsWith("Path does not exist:") &&
      !(listOutputs[1] ?? "").startsWith("["),
    '["src", "README.md", ...] and "Path does not exist: …"',
    JSON.stringify(listOutputs),
  );

  // 第 4 条：`write` 改了第一行，再 `read` 一遍内容真的变了
  const { app: writeApp, fake: writeFake } = await toolApp("write", [
    calling(["w-1", "write", { path: "README.md", content: WRITTEN_TEXT }]),
    { content: "写好了" },
    calling(["r-2", "read", { path: "README.md", range: null }]),
    { content: "再读一遍" },
  ]);
  const writeRun = await openSession(writeApp, "all-tools");
  const wrote = await turn(writeFake, writeRun.session, "改写第一行", 4);
  const reread = await turn(writeFake, writeRun.session, "再读一遍确认", 8);
  check(
    "28 write 改写 README 的第一行：工具回 success，再 read 一遍交回的是新内容（盘上也真的变了）",
    wrote[0] === "success" &&
      reread[0] === WRITTEN_TEXT &&
      (await readFile(resolve(PROJECT, "README.md"), "utf8")) === WRITTEN_TEXT,
    JSON.stringify({ wrote: "success", reread: WRITTEN_TEXT }),
    JSON.stringify({ wrote, reread }),
  );

  // 第 5 条：`exec` 跑得出输出；跑一条 30 秒的命令再中止，1 秒内收场（杀的是进程组）
  const { app: execApp, fake: execFake } = await toolApp("exec", [
    calling(["e-1", "exec", { command: "echo hi", timeout: 10_000 }]),
    { content: "跑完了" },
    calling(["e-2", "exec", { command: "sleep 30", timeout: 60_000 }]),
    { content: "这一句不会来" },
  ]);
  const execRun = await openSession(execApp, "all-tools");
  const echoed = await turn(execFake, execRun.session, "跑一句 echo hi", 4);
  const echoResult = JSON.parse(echoed[0] ?? "null");
  check(
    "29 exec 跑 echo hi：交回的结果里 stdout 是 hi，退出码 0",
    echoResult?.stdout === "hi\n" && echoResult?.exitCode === 0 && echoResult?.killed === false,
    JSON.stringify({ stdout: "hi\n", exitCode: 0, killed: false }),
    JSON.stringify(echoResult),
  );

  execRun.session.push({ content: "跑一条三十秒的" });
  // 判据 30「sleep 30 跑到一半被 session.cancel 中止：1 秒内收场」的两个等待条件：
  // 旧机制等的是「历史正好 6 条」（模型那条带 tool_calls 的回话落地、tool 那条还没建出来的瞬态）与
  // 「正好 7 条」（tool 那条定型）—— v4 一拍一拍驱动，这两个条数是看得见的中间态。现内核先按调用
  // 顺序把 tool 占位消息建好、再去跑工具，6 这个瞬态根本不存在；7 条之后也不会再长（被中止的那一轮
  // 不续请求），8 永远等不到。判据要测的行为一个字没变：等的还是「这一把工具真的开跑」与「这一把
  // 工具收场了」，所以改成按 role + tool_call_id 认那一条、读它的 status（不再 pending 就是收场）。
  await until(
    () => toolMessageOf(execRun.session.agent, "e-2") !== undefined,
    "the sleep tool to be taken",
  );
  await new Promise((resolveLater) => setTimeout(resolveLater, 300));
  const cancelledAt = Date.now();
  await coreHandlers(execApp)["session.cancel"]({ sessionId: execRun.id }, { app: execApp });
  await until(() => toolSettled(execRun.session.agent, "e-2"), "the aborted tool to settle", 5_000);
  const stoppedAfter = Date.now() - cancelledAt;
  // 被中止的那一条结果不会进任何请求体（这一轮到此为止），从历史最后一条读。
  // 那一格可能是空串：被中止的工具如果只靠「返回值」交结果，内核那一拍已经不再等它（`runOneTool`
  // 与 `abortRx` 赛跑），正文就留空。空串按「没有结果」读，判据照样红，但整个脚本不该因为一次
  // `JSON.parse("")` 停在半路 —— 后面还有几十条判据要跑。
  const stoppedBody = textOf(execRun.session.agent.messages.at(-1));
  const stoppedResult = stoppedBody === "" ? undefined : JSON.parse(stoppedBody);
  console.log(`exec (cancelled) -> ${stoppedAfter}ms, ${JSON.stringify(stoppedResult)}`);
  check(
    "30 sleep 30 跑到一半被 session.cancel 中止：1 秒内收场，结果里写明因中止而终止（杀的是进程组，不是等它自己跑完）",
    stoppedAfter < 1_000 &&
      stoppedResult?.terminated === "aborted" &&
      stoppedResult?.killed === true,
    'under 1000ms and terminated "aborted"',
    JSON.stringify({ stoppedAfter, stoppedResult }),
  );

  // 第 6 条：定义只 allow read 时，write 既不在工具表里、也点名也点不到
  const { app: narrowApp, fake: narrowFake } = await toolApp("narrow", [
    calling(
      ["w-2", "write", { path: "README.md", content: "不许写" }],
      ["r-3", "read", { path: "README.md", range: null }],
    ),
    { content: "试过了" },
  ]);
  const narrowRun = await openSession(narrowApp, "read-only");
  const narrowOutputs = await turn(narrowFake, narrowRun.session, "试着写一下再读一下", 5);
  const onDisk = await readFile(resolve(PROJECT, "README.md"), "utf8");
  const narrowReport = await coreHandlers(narrowApp)["host.diagnostics"](
    { sessionId: narrowRun.id },
    { app: narrowApp },
  );
  const writeRejection = narrowReport.report.find((entry) => entry.name === "write");
  console.log(`host.diagnostics (read-only) -> ${JSON.stringify(narrowReport.report)}`);
  // 判据 31（「只 allow read 时 write 点名点不到」）的字面适配：旧机制读的是 v4 那句英文文案
  // `no such tool`；现内核给模型的正文是「未知工具: write，没有找到对应的工具实现。」。判据要测的
  // 行为没变（点不到的名字以「没有这个工具」回给模型，模型照常看到 read 的正文），读的是同一件事
  // 的新字面。
  check(
    "31 权限那一趟在真会话上成立：只 allow read 时 write 点名点不到（no such tool），报告里它是 not-allowed，而 read 照常读得到",
    isUnknownToolSentence(narrowOutputs[0] ?? "") &&
      writeRejection?.why === "not-allowed" &&
      writeRejection.dimension === "tools" &&
      narrowReport.report.every((entry) => entry.name !== "read") &&
      narrowOutputs[1] === onDisk,
    "the unknown-tool sentence for write, not-allowed in the report, and read still working",
    JSON.stringify({ toolOutput: narrowOutputs, writeRejection }),
  );

  // 第 7 条：一个在 candidates 里抛错的来源不拖垮整趟装配
  const { app: brokenApp, fake: brokenFake } = await toolApp("broken", [
    calling(["c-2", "cwd", {}]),
    { content: "知道了" },
  ]);
  brokenApp.sources.register({
    id: "broken",
    discover: async () => {},
    candidates: () => {
      throw new Error("this source is broken on purpose");
    },
    instantiate: () => [],
  });
  const stderrLines = [];
  const writeStderr = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => {
    stderrLines.push(String(chunk));
    return true;
  };
  let brokenRun;
  try {
    brokenRun = await openSession(brokenApp, "all-tools");
  } finally {
    process.stderr.write = writeStderr;
  }
  const brokenOutputs = await turn(brokenFake, brokenRun.session, "你在哪个目录", 4);
  check(
    "32 一个在 candidates 里抛错的来源只让自己出局：另一段会话照常拿到 read / cwd，stderr 里有一句说清是谁坏了",
    brokenOutputs[0] === PROJECT &&
      stderrLines.some((line) => line.includes("broken") && line.includes("skipped")),
    `cwd "${PROJECT}" and a stderr line naming "broken"`,
    JSON.stringify({ outputs: brokenOutputs, stderr: stderrLines }),
  );
  // ── 第八段：剩下的八把（find_text / edit / batch_edit / rename / copy / sleep / spawn / download_file）
  const SEARCH = resolve(PROJECT, "search");
  await rm(SEARCH, { recursive: true, force: true });
  await mkdir(resolve(SEARCH, "node_modules"), { recursive: true });
  await writeFile(
    resolve(SEARCH, "hits.txt"),
    "line one needle\nline two\nneedle again\nthird needle here\n",
    "utf8",
  );
  await writeFile(resolve(SEARCH, "other.txt"), "another needle\n", "utf8");
  // 一行四百多字符：命中内容要被截到 200 并带 `…`
  await writeFile(resolve(SEARCH, "long.txt"), `needle ${"x".repeat(400)}\n`, "utf8");
  await writeFile(
    resolve(SEARCH, "node_modules", "ignored.txt"),
    "needle in node_modules\n",
    "utf8",
  );

  const EDIT_FILE = resolve(PROJECT, "edit-target.txt");
  await writeFile(EDIT_FILE, "alpha\nbeta\nbeta\n", "utf8");
  const CLEAN_FILE = resolve(PROJECT, "edit-clean.txt");
  await writeFile(CLEAN_FILE, "one two three\n", "utf8");
  const BATCH_FILE = resolve(PROJECT, "batch-target.txt");
  await writeFile(BATCH_FILE, "name: old\ncolor: red\n", "utf8");

  const TREE = resolve(PROJECT, "tree");
  const TREE_COPY = resolve(PROJECT, "tree-copy");
  await rm(TREE, { recursive: true, force: true });
  await rm(TREE_COPY, { recursive: true, force: true });
  await mkdir(resolve(TREE, "inner", "deep"), { recursive: true });
  await writeFile(resolve(TREE, "a.txt"), "a\n", "utf8");
  await writeFile(resolve(TREE, "f1.txt"), "from-f1\n", "utf8");
  await writeFile(resolve(TREE, "f2.txt"), "from-f2\n", "utf8");
  await writeFile(resolve(TREE, "inner", "b.txt"), "b\n", "utf8");
  await writeFile(resolve(TREE, "inner", "deep", "c.txt"), "c\n", "utf8");

  // 第 1、2 条：find_text 的命中、三个上限、基目录与兜底那句
  const { app: findApp, fake: findFake } = await toolApp("find", [
    calling(
      [
        "f-1",
        "find_text",
        {
          path: "search",
          pattern: "**/*.txt",
          text: "needle",
          regex: null,
          exclude: null,
          maxMatches: null,
          maxFileSize: null,
          maxLineLength: null,
        },
      ],
      [
        "f-2",
        "find_text",
        {
          path: "search",
          pattern: "**/*.txt",
          text: "needle",
          regex: null,
          exclude: null,
          maxMatches: 1,
          maxFileSize: null,
          maxLineLength: null,
        },
      ],
      [
        "f-3",
        "find_text",
        {
          path: "no-such-dir",
          pattern: "**/*.txt",
          text: "needle",
          regex: null,
          exclude: null,
          maxMatches: null,
          maxFileSize: null,
          maxLineLength: null,
        },
      ],
      [
        "f-4",
        "find_text",
        {
          path: "search",
          pattern: "**/*.txt",
          text: "a-word-that-is-nowhere",
          regex: null,
          exclude: null,
          maxMatches: null,
          maxFileSize: null,
          maxLineLength: null,
        },
      ],
    ),
    { content: "找完了" },
  ]);
  const findRun = await openSession(findApp, "all-tools");
  const findOutputs = await turn(findFake, findRun.session, "搜一下 needle", 7);
  const found = JSON.parse(findOutputs[0] ?? "null");
  const foundCount = Array.isArray(found)
    ? found.reduce((sum, file) => sum + file.matches.length, 0)
    : -1;
  const longLine = Array.isArray(found)
    ? found.find((file) => file.file === "long.txt")?.matches[0]?.content
    : undefined;
  const limited = JSON.parse(findOutputs[1] ?? "null");
  console.log(`find_text -> ${foundCount} 处命中，超长行 ${JSON.stringify(longLine?.slice(-4))}`);
  console.log(`find_text (maxMatches 1) -> ${JSON.stringify(limited).slice(0, 200)}`);
  check(
    "33 find_text 命中：四处文件里共五处（node_modules 被默认排除），超长行截到 200 字符并以 … 结尾",
    foundCount === 5 && longLine !== undefined && longLine.length === 201 && longLine.endsWith("…"),
    "five matches and a 201-character truncated line",
    JSON.stringify({ foundCount, longLine: longLine?.length }),
  );

  check(
    "34 find_text 撞上 maxMatches：正文里明写 truncated 与总数，命中的只有那一条；基目录不存在时交回的是错误（与 glob 同一条）",
    limited?.truncated === true &&
      limited.totalMatches === 1 &&
      limited.results.reduce((sum, file) => sum + file.matches.length, 0) === 1 &&
      (findOutputs[2] ?? "").startsWith("Path does not exist:"),
    'truncated with totalMatches 1 and "Path does not exist: …"',
    JSON.stringify({ limited, base: findOutputs[2] }),
  );

  check(
    "35 find_text 一处都没有时交回的是兜底那句（不是空表）：说清扫了几个文件、排掉了什么、怎么放宽",
    (findOutputs[3] ?? "").startsWith("No match:") &&
      (findOutputs[3] ?? "").includes("3 files") &&
      (findOutputs[3] ?? "").includes("broaden the pattern"),
    'a "No match: …" sentence naming the files scanned',
    JSON.stringify(findOutputs[3]),
  );

  // 第 3 条：edit 的单点替换、只换首次的警告、空串被拒
  const { app: editApp, fake: editFake } = await toolApp("edit", [
    calling(
      [
        "e-1",
        "edit",
        { path: "edit-target.txt", oldText: "beta", newText: "gamma", isReplaceAll: null },
      ],
      [
        "e-2",
        "edit",
        { path: "edit-clean.txt", oldText: "two", newText: "TWO", isReplaceAll: null },
      ],
      ["e-3", "edit", { path: "edit-clean.txt", oldText: "", newText: "boom", isReplaceAll: null }],
    ),
    { content: "改完了" },
  ]);
  const editRun = await openSession(editApp, "all-tools");
  const editOutputs = await turn(editFake, editRun.session, "把 beta 改成 gamma", 6);
  const warned = JSON.parse(editOutputs[0] ?? "null");
  const cleanEdit = JSON.parse(editOutputs[1] ?? "null");
  const emptyEdit = JSON.parse(editOutputs[2] ?? "null");
  console.log(`edit -> ${JSON.stringify(warned)}`);
  check(
    "36 edit 同一个 oldText 出现两次：只换首次、正文里警告（matchCount 2 / replacedCount 1），盘上第二处没动",
    warned?.matchCount === 2 &&
      warned?.replacedCount === 1 &&
      String(warned.result).startsWith("Warning:") &&
      (await readFile(EDIT_FILE, "utf8")) === "alpha\ngamma\nbeta\n" &&
      cleanEdit?.result === "success" &&
      (await readFile(CLEAN_FILE, "utf8")) === "one TWO three\n",
    'Warning with matchCount 2 / replacedCount 1 and "alpha\\ngamma\\nbeta\\n"',
    JSON.stringify({ warned, file: await readFile(EDIT_FILE, "utf8") }),
  );

  check(
    "37 edit 的 oldText 是空串：交回一句「不能为空」，不抛栈、也不动盘",
    emptyEdit?.result === "oldText must not be empty" && emptyEdit.replacedCount === 0,
    'result "oldText must not be empty"',
    JSON.stringify(emptyEdit),
  );

  // 第 4 条：batch_edit 的级联，以及某一条对不上时的那一批
  const { app: batchApp, fake: batchFake } = await toolApp("batch", [
    calling([
      "b-1",
      "batch_edit",
      {
        path: "batch-target.txt",
        replacements: [
          { oldText: "name: old", newText: "name: new", isReplaceAll: null },
          { oldText: "name: new\ncolor", newText: "name: new\ncolour", isReplaceAll: null },
        ],
      },
    ]),
    { content: "第一批改完了" },
    calling([
      "b-2",
      "batch_edit",
      {
        path: "batch-target.txt",
        replacements: [
          { oldText: "name: new", newText: "name: final", isReplaceAll: null },
          { oldText: "not-in-this-file", newText: "x", isReplaceAll: null },
        ],
      },
    ]),
    { content: "第二批改完了" },
  ]);
  const batchRun = await openSession(batchApp, "all-tools");
  const firstBatch = JSON.parse(
    (await turn(batchFake, batchRun.session, "改两处", 4))[0] ?? "null",
  );
  // 第一批落地之后立刻读一份：第二批会把同一处再改一遍
  const afterFirstBatch = await readFile(BATCH_FILE, "utf8");
  const secondBatch = JSON.parse(
    (await turn(batchFake, batchRun.session, "再改两处", 8))[0] ?? "null",
  );
  console.log(`batch_edit -> ${JSON.stringify(firstBatch)}`);
  console.log(`batch_edit (partial) -> ${JSON.stringify(secondBatch)}`);
  check(
    "38 batch_edit 按顺序级联：第二条的 oldText 用的是第一条改完之后的内容，最终文件是 name: new 与 colour: red",
    firstBatch?.result === "success" &&
      firstBatch.replacedCount === 2 &&
      afterFirstBatch === "name: new\ncolour: red\n",
    'success with replacedCount 2 and "name: new\\ncolour: red\\n"',
    JSON.stringify({ firstBatch, afterFirstBatch }),
  );

  check(
    "39 batch_edit 某一条对不上：换成的照常落地并计数、没换成的回显原文与新文与原因（账 6.20 的 partial）—— 判据第 4 条要的「整批不落地」与账相反，按账走",
    secondBatch?.result === "partial" &&
      secondBatch.replacedCount === 1 &&
      secondBatch.failed?.length === 1 &&
      secondBatch.failed[0].oldText === "not-in-this-file" &&
      secondBatch.failed[0].newText === "x" &&
      (await readFile(BATCH_FILE, "utf8")) === "name: final\ncolour: red\n",
    'partial with one failed entry and "name: final\\ncolour: red\\n"',
    JSON.stringify({ secondBatch, file: await readFile(BATCH_FILE, "utf8") }),
  );

  // 第 5 条：copy 递归拷一棵树（目标已存在时的口径），rename 覆盖已存在的文件
  // 一轮里的几把工具是并行跑的：互相有先后的两步要分到两轮，否则谁先到盘上是谁的事
  const { app: moveApp, fake: moveFake } = await toolApp("move", [
    calling(["c-1", "copy", { src: "tree", dest: "tree-copy", recursive: true }]),
    { content: "拷完了" },
    calling(
      ["c-2", "copy", { src: "tree", dest: "tree-copy", recursive: true }],
      ["r-1", "rename", { oldPath: "tree/f1.txt", newPath: "tree/f2.txt" }],
    ),
    { content: "又拷了一份、也挪了一个" },
  ]);
  const moveRun = await openSession(moveApp, "all-tools");
  const firstCopy = await turn(moveFake, moveRun.session, "拷一份 tree", 4);
  const secondCopy = await turn(moveFake, moveRun.session, "再拷一份、再挪一个", 9);
  const copiedDeep = await stat(resolve(TREE_COPY, "inner", "deep", "c.txt")).catch(() => null);
  const movedAway = await stat(resolve(TREE, "f1.txt")).catch(() => null);
  const overwritten = await readFile(resolve(TREE, "f2.txt"), "utf8").catch(() => null);
  console.log(`copy / rename -> ${JSON.stringify([...firstCopy, ...secondCopy])}`);
  check(
    "40 copy 递归拷一棵树（目标已存在时再拷一次也是 success：合并目录、覆盖同名文件），rename 覆盖已存在的目标文件、源不再在",
    firstCopy[0] === "success" &&
      secondCopy[0] === "success" &&
      secondCopy[1] === "success" &&
      copiedDeep?.isFile() === true &&
      movedAway === null &&
      overwritten === "from-f1\n",
    'three "success", the deep copy present, and f2 overwritten with f1 content',
    JSON.stringify({
      firstCopy,
      secondCopy,
      copiedDeep: copiedDeep !== null,
      movedAway,
      overwritten,
    }),
  );

  // 第 6 条：sleep 的上限、正常等待、以及中止
  const { app: sleepApp, fake: sleepFake } = await toolApp("sleep", [
    calling(["s-1", "sleep", { ms: 400_000 }], ["s-2", "sleep", { ms: 50 }]),
    { content: "等完了" },
    calling(["s-3", "sleep", { ms: 30_000 }]),
    { content: "这一句不会来" },
  ]);
  const sleepRun = await openSession(sleepApp, "all-tools");
  const sleepOutputs = await turn(sleepFake, sleepRun.session, "等一下", 5);
  const tooLong = JSON.parse(sleepOutputs[0] ?? "null");
  const waited = JSON.parse(sleepOutputs[1] ?? "null");
  console.log(`sleep -> ${JSON.stringify({ tooLong, waited })}`);
  check(
    "41 sleep 超过 30 万毫秒被拒（一句话，不说「成功但没睡够」）；正常 sleep 50 回 aborted: false",
    tooLong?.success === false &&
      String(tooLong.error).includes("300000") &&
      waited?.success === true &&
      waited.aborted === false &&
      waited.waitedMs === 50,
    "a refusal naming 300000ms and {success: true, aborted: false}",
    JSON.stringify({ tooLong, waited }),
  );

  sleepRun.session.push({ content: "等三十秒" });
  // 判据 42「sleep 跑到一半被 session.cancel 中止：1 秒内收场」的两个等待条件，与判据 30 同一件事：
  // 旧机制靠「历史正好 7 条 / 正好 8 条」这两个 v4 逐拍驱动下才存在的中间条数，现内核先建 tool 占位
  // 再跑工具，7 条之后也不会再长；判据要测的行为没变（等这一把 sleep 开跑、等它收场），改成按
  // role + tool_call_id 认那一条、读它的 status。
  await until(
    () => toolMessageOf(sleepRun.session.agent, "s-3") !== undefined,
    "the sleep tool to be taken",
  );
  await new Promise((resolveLater) => setTimeout(resolveLater, 200));
  const sleepCancelledAt = Date.now();
  await coreHandlers(sleepApp)["session.cancel"]({ sessionId: sleepRun.id }, { app: sleepApp });
  await until(
    () => toolSettled(sleepRun.session.agent, "s-3"),
    "the aborted tool to settle",
    5_000,
  );
  const sleepStoppedAfter = Date.now() - sleepCancelledAt;
  // 与判据 30 同一处读法：被中止的工具那一格可能是空串（内核那一拍已经不再等工具的返回值），
  // 空串按「没有结果」读 —— 判据照样红，但不要让 `JSON.parse("")` 把整趟脚本停在这里。
  const sleepBody = textOf(sleepRun.session.agent.messages.at(-1));
  const sleepAborted = sleepBody === "" ? undefined : JSON.parse(sleepBody);
  console.log(`sleep (cancelled) -> ${sleepStoppedAfter}ms, ${JSON.stringify(sleepAborted)}`);
  check(
    "42 sleep 跑到一半被 session.cancel 中止：1 秒内收场并回 aborted: true（不是等够三十秒再说一句）",
    sleepStoppedAfter < 1_000 && sleepAborted?.aborted === true && sleepAborted.success === false,
    "under 1000ms and aborted true",
    JSON.stringify({ sleepStoppedAfter, sleepAborted }),
  );

  // 第 7 条：spawn 立刻返回，那条命令自己跑完
  const SPAWN_MARK = resolve(PROJECT, "spawned.txt");
  await rm(SPAWN_MARK, { force: true });
  const { app: spawnApp, fake: spawnFake } = await toolApp("spawn", [
    calling([
      "p-1",
      "spawn",
      { command: "sleep 3; printf done > spawned.txt", cwd: null, detached: null },
    ]),
    { content: "起来了" },
  ]);
  const spawnRun = await openSession(spawnApp, "all-tools");
  const spawnStartedAt = Date.now();
  const spawnOutputs = await turn(spawnFake, spawnRun.session, "起一个后台的", 4);
  const spawnElapsed = Date.now() - spawnStartedAt;
  const spawned = JSON.parse(spawnOutputs[0] ?? "null");
  const markedRightAfter = await stat(SPAWN_MARK).catch(() => null);
  console.log(`spawn -> ${spawnElapsed}ms, ${JSON.stringify(spawned)}`);
  await new Promise((resolveLater) => setTimeout(resolveLater, 3_500));
  const markedLater = await readFile(SPAWN_MARK, "utf8").catch(() => null);
  check(
    "43 spawn 立刻返回（交回 pid，不等那条命令跑完）：3 秒后它自己把标记文件写出来了",
    spawned?.started === true &&
      typeof spawned.pid === "number" &&
      spawnElapsed < 2_000 &&
      markedRightAfter === null &&
      markedLater === "done",
    'started true with a pid, no marker right away, "done" 3.5s later',
    JSON.stringify({
      spawnElapsed,
      spawned,
      markedRightAfter: markedRightAfter !== null,
      markedLater,
    }),
  );

  // 第 8 条：download_file 下一份真的东西，失败时不动盘上原有的那一份
  const DOWNLOAD_BYTES = Buffer.from("binary-ish-payload-0123456789", "utf8");
  const downloadServer = createServer((request, response) => {
    if (request.url === "/file.bin") {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(DOWNLOAD_BYTES);
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not here");
  });
  servers.push(downloadServer);
  await new Promise((done) => downloadServer.listen(0, "127.0.0.1", done));
  const downloadBase = `http://127.0.0.1:${downloadServer.address().port}`;
  const DOWNLOADS = resolve(PROJECT, "downloads");
  const KEEP_FILE = resolve(PROJECT, "keep.bin");
  await rm(DOWNLOADS, { recursive: true, force: true });
  await mkdir(DOWNLOADS, { recursive: true });
  await writeFile(KEEP_FILE, "sentinel-that-must-survive", "utf8");

  const { app: downloadApp, fake: downloadFake } = await toolApp("download", [
    calling(
      [
        "d-1",
        "download_file",
        { url: `${downloadBase}/file.bin`, outputPath: "downloads", timeout: 10_000 },
      ],
      [
        "d-2",
        "download_file",
        { url: `${downloadBase}/nope.bin`, outputPath: "keep.bin", timeout: 10_000 },
      ],
    ),
    { content: "下完了" },
  ]);
  const downloadRun = await openSession(downloadApp, "all-tools");
  const downloadOutputs = await turn(downloadFake, downloadRun.session, "下一个文件", 5);
  const downloaded = JSON.parse(downloadOutputs[0] ?? "null");
  const refused = JSON.parse(downloadOutputs[1] ?? "null");
  const saved = await readFile(resolve(DOWNLOADS, "file.bin"), "utf8").catch(() => null);
  console.log(`download_file -> ${JSON.stringify(downloaded)}`);
  console.log(`download_file (404) -> ${JSON.stringify(refused)}`);
  check(
    "44 download_file 从本地服务下一份：落在给的目录里、字节逐字相同；目标不存在时正文如实说是 404，且不动同名的那一份",
    downloaded?.success === true &&
      downloaded.filePath === resolve(DOWNLOADS, "file.bin") &&
      saved === DOWNLOAD_BYTES.toString("utf8") &&
      refused?.success === false &&
      String(refused.error).includes("HTTP 404") &&
      refused.note === undefined &&
      (await readFile(KEEP_FILE, "utf8")) === "sentinel-that-must-survive",
    'success for file.bin, "HTTP 404" for nope.bin, keep.bin untouched',
    JSON.stringify({ downloaded, refused, keep: await readFile(KEEP_FILE, "utf8") }),
  );

  // 第 9 条：discover 抛错的来源不拖垮整趟唤醒
  const { app: discoverApp, fake: discoverFake } = await toolApp("discover-broken", [
    calling(["c-3", "cwd", {}]),
    { content: "知道了" },
  ]);
  discoverApp.sources.register({
    id: "broken-discover",
    discover: async () => {
      throw new Error("this source cannot discover on purpose");
    },
    candidates: () => [],
    instantiate: () => [],
  });
  const discoverStderr = [];
  const writeStderrAgain = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => {
    discoverStderr.push(String(chunk));
    return true;
  };
  let discoverRun;
  try {
    discoverRun = await openSession(discoverApp, "all-tools");
  } finally {
    process.stderr.write = writeStderrAgain;
  }
  const discoverOutputs = await turn(discoverFake, discoverRun.session, "你在哪个目录", 4);
  check(
    "45 一个在 discover 里抛错的来源只让自己出局：另一段会话照常唤醒、手上有 read / cwd，stderr 里有一句说清是谁坏了",
    discoverOutputs[0] === PROJECT &&
      discoverStderr.some((line) => line.includes("broken-discover") && line.includes("skipped")),
    `cwd "${PROJECT}" and a stderr line naming "broken-discover"`,
    JSON.stringify({ outputs: discoverOutputs, stderr: discoverStderr }),
  );
  // ── 第九段：素材域与看图（view_image 交回来的是一个本机素材引用，出网那一刻才变成字节）
  // 1x1 的 PNG：形状合法，字节几十个，比一眼看得出的假图有用
  const PNG_BYTES = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  await writeFile(resolve(PROJECT, "picture.png"), PNG_BYTES);

  const { app: visionApp, fake: visionFake } = await toolApp(
    "vision",
    [
      calling(
        ["v-1", "view_image", { path_or_url: "picture.png" }],
        ["v-2", "view_image", { path_or_url: "picture.png" }],
      ),
      { content: "看到了" },
    ],
    { vision: true },
  );
  const visionRun = await openSession(visionApp, "all-tools");
  await turn(visionFake, visionRun.session, "看看这张图", 5);
  const pictureMessages = visionRun.session.agent.messages.filter(
    (message) => message.role === "tool",
  );
  const picture = pictureMessages[0]?.content?.[0];
  const pictureJson = JSON.stringify(pictureMessages.map((message) => message.content));
  console.log(`view_image -> ${pictureJson}`);
  check(
    "46 view_image 交回的是一个图片块（assetId + mimeType），历史正文里没有 base64、也没有那份字节",
    pictureMessages.length === 2 &&
      picture?.type === "image" &&
      typeof picture.assetId === "string" &&
      picture.mimeType === "image/png" &&
      !pictureJson.includes("base64") &&
      !pictureJson.includes(PNG_BYTES.toString("base64").slice(0, 24)),
    '{type: "image", assetId: "…", mimeType: "image/png"} and no base64',
    pictureJson.slice(0, 200),
  );

  check(
    "47 同一张图看两次：素材表里仍只有一行（内容摘要去重），两次交回的是同一个 assetId",
    visionApp.store.assets.list().length === 1 &&
      pictureMessages[1]?.content?.[0]?.assetId === picture?.assetId,
    "one asset row and one shared assetId",
    JSON.stringify({
      rows: visionApp.store.assets.list().length,
      ids: pictureMessages.map((message) => message.content[0]?.assetId),
    }),
  );

  // 方言出网那一格：最后那次请求里，工具结果被拆成了两条 ——
  // ① `tool` 那条只剩文本（`ChatCompletionsModel.wireToolResult` 只把文本留在里面：这一面的工具消息
  //   只收文本段，图片写在里面时有的端点直接回 400）；
  // ② 那张图抬到了紧随其后的那条 `user` 消息的 `image_url` 上（它前面还有一句 `[<tool_call_id> 的输出]`）。
  // 两件事都在同一条判据里：只验①或只验②都会把「图丢在 tool 里」或者「图根本没抬上去」那种错读成绿。
  const wireMessages = visionFake.requests.at(-1).body.messages;
  const wireToolAt = wireMessages.findLastIndex((message) => message.role === "tool");
  const wireTool = wireMessages[wireToolAt];
  const toolContent = wireTool?.content;
  // 「只剩文本」：一串文本（这一段实现拼出来的就是那一串），或者一组纯文本段
  const toolKeptTextOnly =
    typeof toolContent === "string" ||
    (Array.isArray(toolContent) &&
      toolContent.every((part) => typeof part === "string" || part?.type === "text"));
  const carriedBy = wireMessages[wireToolAt + 1];
  const picturePart = Array.isArray(carriedBy?.content)
    ? carriedBy.content.find((part) => part?.type === "image_url")
    : undefined;
  const dataUrl = picturePart?.image_url?.url ?? "";
  const prefix = "data:image/png;base64,";
  const onTheWire = dataUrl.startsWith(prefix)
    ? Buffer.from(dataUrl.slice(prefix.length), "base64")
    : null;
  console.log(`wire tool message -> ${JSON.stringify(toolContent)}`);
  console.log(`wire image part -> ${JSON.stringify(picturePart).slice(0, 120)}…`);
  check(
    "48 方言出网：`tool` 那条只剩文本，那张图在紧随的 user 消息的 image_url 上，base64 解出来与源字节逐字相同",
    toolKeptTextOnly &&
      carriedBy?.role === "user" &&
      picturePart?.type === "image_url" &&
      onTheWire !== null &&
      Buffer.compare(onTheWire, PNG_BYTES) === 0,
    "a text-only tool message and, on the user message right after it, an image_url part whose base64 decodes to the source bytes",
    JSON.stringify({
      tool: { role: wireTool?.role, content: typeof toolContent, textOnly: toolKeptTextOnly },
      carrier: { role: carriedBy?.role, type: picturePart?.type, bytes: onTheWire?.length },
    }),
  );

  // 模型收不了图：装配那一趟把它拒成 model-input（而不是让它调一个注定失败的入口）
  const { app: blindApp, fake: blindFake } = await toolApp(
    "blind",
    [calling(["v-3", "view_image", { path_or_url: "picture.png" }]), { content: "看不了" }],
    { vision: false },
  );
  const blindRun = await openSession(blindApp, "all-tools");
  const blindOutputs = await turn(blindFake, blindRun.session, "试着看一眼", 4);
  const blindReport = await coreHandlers(blindApp)["host.diagnostics"](
    { sessionId: blindRun.id },
    { app: blindApp },
  );
  const blindRejection = blindReport.report.find((entry) => entry.name === "view_image");
  console.log(`host.diagnostics (text-only model) -> ${JSON.stringify(blindRejection)}`);
  // 判据 49（「模型收不了图时 view_image 点名点不到」）的字面适配：与判据 31 同一条 —— 旧机制读的是
  // v4 那句英文 `no such tool`，现内核回给模型的是「未知工具: …，没有找到对应的工具实现。」。行为
  // 没变（点不到的名字以「没有这个工具」回给模型）。
  check(
    "49 模型 declaration.input 里没有 image：装配把 view_image 拒成 model-input，报告里看得见，会话里点名也点不到",
    blindRejection?.why === "model-input" &&
      blindRejection.needs === "image" &&
      isUnknownToolSentence(blindOutputs[0] ?? ""),
    'model-input "image" and the unknown-tool sentence',
    JSON.stringify({ blindRejection, output: blindOutputs[0] }),
  );

  // 字节既不在缓存也不在库里：抛的是那句成品句子，不静默丢图
  const blindModel = new ChatCompletionsModel({
    id: "fake-model",
    declaration: { input: ["text", "image"], tools: true },
    baseUrl: blindFake.url,
    apiKey: "k",
    endpointId: "tools-endpoint",
    assets: { fileIdOf: () => undefined, contentOf: () => undefined },
  });
  // `run` 是异步生成器：只有真去取第一片，拼请求体那一拍才会执行，句子也才抛得出来
  const imageFailure = await failureOf(async () => {
    for await (const chunk of blindModel.run({
      messages: [
        {
          id: "m-image",
          role: "user",
          createdAt: Date.now(),
          content: [{ type: "image", assetId: "asset-that-is-gone", mimeType: "image/png" }],
        },
      ],
      tools: [],
    })) {
      void chunk;
    }
  });
  check(
    "50 字节不在（缓存里没有、库里也没有）时抛的是那句成品句子，不静默丢图",
    imageFailure !== undefined &&
      imageFailure.message === '发不出图片「asset-that-is-gone」：它的字节没有装进来',
    '发不出图片「asset-that-is-gone」：它的字节没有装进来',
    imageFailure === undefined ? "no error" : JSON.stringify(imageFailure.message),
  );

  // ── 第十段：钩子（能拒的那四档、顺序、闲的那一拍）
  // 这里的执行体都不经会话造：钩子挂在执行体这一层，与宿主、账、装配都无关
  const hookModel = async (label, replies) => {
    const fake = await startFake({ port: 0, replies });
    fakes.push(fake);
    return {
      fake,
      model: new ChatCompletionsModel({
        id: "fake-model",
        declaration: { input: ["text"], tools: true },
        baseUrl: fake.url,
        apiKey: "core-tools",
      }),
    };
  };
  const sentence = (text) => new Message({ role: "user", content: [{ type: "text", text }] });

  // 内循环开跑那一格：拒了就是这一次请求根本不发生
  const inner = await hookModel("hooks-inner", [{ content: "这一句照常跑" }]);
  const denials = [];
  let refusing = true;
  const gated = new Agent({ model: inner.model, lifetime: "resident" });
  gated.use({ onInnerLoopStart: () => (refusing ? "这一次请求先不跑" : undefined) });
  gated.on("denied", (denial) => denials.push(denial));
  // 判据 51/52 的驱动口径：旧机制是 v4 的 `step()` —— 外面一拍一拍驱动，「这一拍跑了没有」就是它的
  // 返回值。现内核没有也不许有 `step()`（这一轮重构的底线）：改成常驻 agent，`start()` 一次，投递
  // 走 `send()`，外循环自己取件并收尾。判据要测的行为一个字没动（拒了一轮之后循环还活着，再投一句
  // 照样跑），只是把「这一拍」换成「这一批真的收尾了」—— 数 `outer-loop-end` 的条数，与 step() 的
  // 返回值说的是同一件事：这一批从头跑到尾了。
  let outerEnds = 0;
  gated.on("outer-loop-end", () => {
    outerEnds += 1;
  });
  gated.start();
  // 投递口径：`send()` 收内容不收 Message，取那条 user 消息的正文
  gated.send(sentence("被拒的那一句").content);
  await until(() => denials.length === 1 && outerEnds === 1, "the refused turn to settle");
  const firstStep = outerEnds === 1;
  console.log(
    `innerLoopStart refused -> requests ${inner.fake.requests.length}, history ${JSON.stringify(gated.messages.map((message) => message.role))}, denials ${JSON.stringify(denials)}`,
  );
  check(
    "51 onInnerLoopStart 拒绝：假端点一次请求都没有，历史里只有那句 user、一条 assistant 都没留下，理由报到了 onDenied",
    firstStep === true &&
      inner.fake.requests.length === 0 &&
      gated.messages.length === 1 &&
      gated.messages[0].role === "user" &&
      textOf(gated.messages[0]) === "被拒的那一句" &&
      denials.length === 1 &&
      denials[0].hook === "onInnerLoopStart" &&
      denials[0].reason === "这一次请求先不跑",
    "no request, one user message, one denial carrying the reason",
    JSON.stringify({
      requests: inner.fake.requests.length,
      roles: gated.messages.map((message) => message.role),
      denials,
    }),
  );

  refusing = false;
  gated.send(sentence("这一句不拒").content);
  // 同上：不再有 `step()`，等的是「这一批也真的跑了」—— 第二句放进队列、外循环取走、请求发了、
  // 回话落地，批尾那一拍（`outer-loop-end`）到了。行为与 v4 那句 `secondStep === true` 相同。
  await until(
    () => outerEnds === 2 && inner.fake.requests.length === 1 && gated.messages.length === 3,
    "the second turn to finish",
  );
  const secondStep = outerEnds === 2;
  check(
    "52 拒绝之后这一轮收尾、循环还活着：再投一句照常跑完，那句话后面跟着模型的回话",
    secondStep === true &&
      inner.fake.requests.length === 1 &&
      gated.messages.length === 3 &&
      gated.messages[2].role === "assistant" &&
      textOf(gated.messages[2]) === "这一句照常跑",
    "one request and a trailing assistant message",
    JSON.stringify({
      requests: inner.fake.requests.length,
      roles: gated.messages.map((message) => message.role),
    }),
  );
  gated.stop();

  // 一次调用那一格：拒了就是这一次调用根本不发生，理由交给模型读
  const counted = { calls: 0 };
  const refusedTool = {
    name: "read_nothing",
    description: "Report how many times it was really asked to run",
    parameters: { type: "object", properties: {} },
    call: async () => {
      counted.calls += 1;
      return "工具真的跑了";
    },
  };
  const tool = await hookModel("hooks-tool", [
    { toolCalls: [{ id: "d-1", name: "read_nothing", arguments: "{}" }] },
    { content: "那就先不动" },
  ]);
  const guarded = new Agent({ model: tool.model, tools: [refusedTool], lifetime: "one-shot" });
  guarded.use({
    onToolStart: () => 'Refused "read_nothing": 这一段会话不许动这个工具',
  });
  // 判据 53（「onToolStart 拒绝：工具一次都没跑，那条 tool 消息的正文就是拒因」）的投递口径：旧机制是
  // 「`push` 一条 + `runOnce()`」，现内核的一次性 agent 只接受第一次投递，`send()` 之后 runOnce 自己
  // 那次投递会当场抛 closed（这一段原先就是这么断的）。改成 runOnce(input)：那一句就是唯一一次投递，
  // 行为一个字没变（一次投递、一次回话，工具在门那一拍被拒）。
  const guardedHistory = await guarded.runOnce(sentence("动一下那个工具").content);
  const refusalMessage = guardedHistory.find((message) => message.role === "tool");
  console.log(
    `onToolStart refused -> ${JSON.stringify({ calls: counted.calls, tool: refusalMessage && textOf(refusalMessage), last: textOf(guardedHistory.at(-1)) })}`,
  );
  check(
    "53 onToolStart 拒绝：工具一次都没跑（自己的计数是 0），历史里那条 role: tool 的正文就是那句拒因、tool_call_id 对得上，模型照常接着说",
    counted.calls === 0 &&
      refusalMessage !== undefined &&
      textOf(refusalMessage).includes("这一段会话不许动这个工具") &&
      refusalMessage.tool_call_id === "d-1" &&
      guardedHistory.at(-1)?.role === "assistant" &&
      textOf(guardedHistory.at(-1)) === "那就先不动",
    "zero tool calls and a tool message carrying the refusal",
    JSON.stringify({
      calls: counted.calls,
      toolText: refusalMessage === undefined ? null : textOf(refusalMessage),
    }),
  );

  // 闲的那一拍：连投两句，只在最后一句之后报一次
  const idles = [];
  const trail = [];
  const idle = await hookModel("hooks-idle", [
    { content: "第一句答完了" },
    { content: "第二句答完了" },
  ]);
  const drained = new Agent({ model: idle.model, lifetime: "resident" });
  // 钩子名改对：这里原先写的 `outerLoopStart` / `outerLoopEnd` 在现内核里不是钩子名（`AgentPlugin`
  // 上是 `onOuterLoopStart` / `onOuterLoopEnd`），挂上去等于没挂，那两拍一片都不进 trail —— 判据 55
  // 数的正是这两拍，所以这是判据自己的笔误，判据要测的行为不变。
  // 返回值也一并收干净：`onInnerLoopStart` 是**能拒**的钩子（返回一个字就是「这一轮不跑」），而
  // `trail.push()` 交回的是数组长度 —— 箭头函数直接把它当返回值交出去，现内核就把这一轮当成被拒
  // （历史里连 assistant 占位都不建、请求一次都不发）。那是写法的意外产物，不是判据要测的拒，
  // 所以这六拍一律写成不带返回值的块。
  drained.use({
    onIdle: () => {
      idles.push("idle");
    },
  });
  drained.use({
    onStart: () => {
      trail.push("start");
    },
    onOuterLoopStart: () => {
      trail.push("outerStart");
    },
    onInnerLoopStart: () => {
      trail.push("innerStart");
    },
    onInnerLoopEnd: () => {
      trail.push("innerEnd");
    },
    onOuterLoopEnd: () => {
      trail.push("outerEnd");
    },
  });
  // 判据 54/55（「连投两句：跑第一句那一拍 onIdle 一次都没有、两句跑完恰好一次」「外循环的两头一句
  // 一轮」）的驱动口径：旧机制是 v4 的 `step()` 逐拍驱动，一拍正好跑掉一句，于是两句 = 两轮外循环、
  // 第一句收尾时队列里还压着第二句所以不报闲。现内核没有 `step()`，改成常驻 agent：`start()` 一次、
  // 投递走 `send()`、等 `outer-loop-end` 条数。判据要测的行为一个字没动。
  // 一次取件是一批（`asTakeAll()` 整批取走）：两句都先排进队列就会被同一批取走、并成一轮，那与 v4 那
  // 句「连投两句」测到的现象不是一回事了（会有两句同批、一轮、只报一次 idle，但 trail 少一对外循环）。
  // 所以第二句在第一句那一轮跑着的时候投（端点先卡住，投完再放流）：两句各占一轮，而第一句收尾时队列
  // 里仍压着第二句 —— v4 说得出的那两个事实照样成立。
  let drainedEnds = 0;
  drained.on("outer-loop-end", () => {
    drainedEnds += 1;
  });
  // 「跑第一句那一拍 onIdle 一次都没有」这一格在现内核里不能再「跑到第一轮结束时读一次」：轮与轮之间
  // 可能只隔几毫秒，轮询（20ms 一拍）会跨过去，看到的是「两轮都跑完了」。所以改成在 `inner-loop-end`
  // 那条事件里现记一次 —— 事件是同步到的，那一刻 `idles` 里有没有东西就是判据要的那个事实，
  // 与 v4 那句「第一拍之后数一次」测的是同一件事。
  let idlesAtFirstInnerEnd;
  drained.on("inner-loop-end", () => {
    if (idlesAtFirstInnerEnd === undefined) idlesAtFirstInnerEnd = idles.length;
  });
  drained.start();
  idle.fake.hold(true);
  drained.send(sentence("第一句").content);
  await until(() => idle.fake.requests.length === 1, "the first sentence to reach the endpoint");
  drained.send(sentence("第二句").content);
  idle.fake.hold(false);
  await until(() => drainedEnds === 2, "both turns to end");
  const idlesAfterFirst = idlesAtFirstInnerEnd;
  // 批尾那一拍之后才有 `idle`（`setState` 排在 `outer-loop-end` 之后）：让出一拍再读
  await new Promise((resolveLater) => setTimeout(resolveLater, 50));
  console.log(
    `onIdle -> after first ${idlesAfterFirst}, after both ${idles.length}, trail ${trail.join(",")}`,
  );
  check(
    "54 连投两句：跑第一句的那一拍 onIdle 一次都没有，两句都跑完之后恰好一次",
    idlesAfterFirst === 0 && idles.length === 1,
    "0 while the first turn runs, 1 after both",
    JSON.stringify({ first: idlesAfterFirst, both: idles.length }),
  );

  check(
    "55 onStart 只报一次，外循环的两头一句一轮：两句跑完是 start 加两遍 outerStart … outerEnd",
    trail.join(",") ===
      "start,outerStart,innerStart,innerEnd,outerEnd,outerStart,innerStart,innerEnd,outerEnd",
    "start once and two full outer loops",
    trail.join(","),
  );
  drained.stop();

  // 挂两组的顺序：第二个看到的是第一个跑完之后的现场
  const ordered = await hookModel("hooks-order", [{ content: "顺序看完了" }]);
  const observed = [];
  const stamp = { at: "还没有人动过" };
  const sequenced = new Agent({ model: ordered.model, lifetime: "resident" });
  sequenced.use({
    onStart: async () => {
      // 真的等一下：第二个钩子要是没等它就报，看到的是上一格
      await new Promise((resolveLater) => setTimeout(resolveLater, 20));
      stamp.at = "第一个跑完了";
      observed.push(`first:${stamp.at}`);
    },
  });
  sequenced.use({ onStart: () => observed.push(`second:${stamp.at}`) });
  // 判据 56（「use(hooks) 按挂上的顺序跑、前一个收完才问下一个」）的驱动口径：旧机制 `step()` 一并
  // 驱动了这一拍，现内核没有 `step()` —— 常驻 agent `start()` 一次、投递走 `send()`，等的是「那一句
  // 跑完了」与「两个 onStart 都跑完了」。判据要测的行为一个字没动（第二个钩子看到第一个改过的现场）。
  sequenced.start();
  sequenced.send(sentence("看看顺序").content);
  await until(
    () => observed.length === 2 && sequenced.messages.length === 2,
    "both onStart hooks to finish",
  );
  sequenced.stop();
  console.log(`use order -> ${JSON.stringify(observed)}`);
  check(
    "56 use(hooks) 按挂上的顺序跑、前一个收完才问下一个：第二个钩子看到的是第一个改过之后的现场",
    observed.length === 2 &&
      observed[0] === "first:第一个跑完了" &&
      observed[1] === "second:第一个跑完了",
    '["first:第一个跑完了","second:第一个跑完了"]',
    JSON.stringify(observed),
  );

  // ── 第十一段：用量的唯一读法（最近一条带用量的回答，不是求和、也不是存下来的第二份）
  const withUsage = [
    sentence("第一句"),
    new Message({
      role: "assistant",
      content: [{ type: "text", text: "第一次回答" }],
      usage: { prompt_tokens: 1234, completion_tokens: 56, total_tokens: 1290 },
    }),
    new Message({
      role: "assistant",
      content: [{ type: "text", text: "第二次回答" }],
      usage: { prompt_tokens: 4321, completion_tokens: 7, total_tokens: 4328 },
    }),
    sentence("第二句"),
  ];
  const measured = lastPromptTokens(withUsage);
  const nothing = lastPromptTokens([sentence("还没有回答过"), sentence("再说一句")]);
  console.log(`lastPromptTokens -> ${JSON.stringify({ measured, nothing })}`);
  check(
    "57 lastPromptTokens 取的是历史里最近一条带 usage 的 assistant 的 prompt_tokens（4321，不是求和 5555、也不是第一条的 1234）",
    measured === 4321,
    "4321",
    JSON.stringify(measured),
  );
  check(
    "58 历史里一条 usage 都没有时交回 undefined（不是 0）：那是「数不出来」，不是「输入是空的」",
    nothing === undefined,
    "undefined",
    JSON.stringify(nothing),
  );

  // ── 第十二段：硬线防护（guard 线之上的那一次请求根本不发出去）
  const { app: guardApp, fake: guardFake } = await toolApp("guard", [
    { content: "第一次回答" },
    { content: "改过线之后的回答" },
  ]);
  const watched = await openSession(guardApp, "guarded");
  const refusals = [];
  watched.session.agent.on("denied", (denial) => refusals.push(denial));
  /** 这一段历史里最近一条带用量的回答：护栏读的就是这一个数 */
  const usageOf = () => lastPromptTokens(watched.session.agent.messages);
  const rolesOf = (messages) => messages.map((message) => message.role);

  watched.session.push({ content: "第一句" });
  await until(() => usageOf() !== undefined, "the first reply to come back with a usage");
  const settledRequests = guardFake.requests.length;
  console.log(`guard -> usage ${usageOf()}, requests ${settledRequests}`);
  check(
    "59 第一轮先把用量说出来：假端点回的是 prompt_tokens 21，历史里那条 assistant 带着它（后面的判定全靠这个数）",
    usageOf() === 21 && settledRequests === 1,
    "usage 21 after one request",
    JSON.stringify({ usage: usageOf(), requests: settledRequests }),
  );

  watched.session.push({ content: "第二句" });
  await until(() => refusals.length > 0, "the guarded request to be denied");
  await until(() => watched.session.agent.state === "idle", "the blocked turn to settle");
  const blocked = watched.session.agent.messages;
  // 读法适配：`denied` 那条事件的载荷现在带着 `agent` 这个活引用（判据 51 读的 `hook` / `reason`
  // 照旧在），整个对象 `JSON.stringify` 会撞循环引用。这里只取打印用的两格，判据本身一个字没改。
  const denialReading = (denial) =>
    denial === undefined ? undefined : { hook: denial.hook, reason: denial.reason };
  console.log(
    `guard blocked -> ${JSON.stringify({ requests: guardFake.requests.length, roles: rolesOf(blocked), denial: denialReading(refusals[0]) })}`,
  );
  check(
    "60 21 ≥ 10：那一轮 0 请求（假端点的计数一个没动），历史里不留下 assistant 回话，只多出那句 user",
    guardFake.requests.length === settledRequests &&
      blocked.length === 3 &&
      blocked[2].role === "user" &&
      textOf(blocked[2]) === "第二句" &&
      blocked.filter((message) => message.role === "assistant").length === 1,
    "no request and no assistant message",
    JSON.stringify({ requests: guardFake.requests.length, roles: rolesOf(blocked) }),
  );

  const blockedNotices = guardApp.notices.list(watched.id);
  console.log(`guard notice -> ${JSON.stringify(blockedNotices.map((notice) => notice.message))}`);
  check(
    "61 撞线留一条会话级的永久通知：码是 guard_blocked、durationMs null，正文里有用量、线、一句出路三样事实",
    blockedNotices.length === 1 &&
      blockedNotices[0].code === "guard_blocked" &&
      blockedNotices[0].durationMs === null &&
      blockedNotices[0].sessionId === watched.id &&
      blockedNotices[0].message.includes("输入用了 21 tokens") &&
      blockedNotices[0].message.includes("防护阈值 10") &&
      blockedNotices[0].message.includes("换模型"),
    "one permanent guard_blocked notice carrying both numbers and a way out",
    JSON.stringify(
      blockedNotices.map((notice) => ({
        code: notice.code,
        durationMs: notice.durationMs,
        message: notice.message,
      })),
    ),
  );

  watched.session.push({ content: "第三句" });
  await until(() => refusals.length > 1, "the second denial");
  await until(() => watched.session.agent.state === "idle", "the second blocked turn to settle");
  console.log(
    `guard blocked twice -> ${JSON.stringify({ notices: guardApp.notices.list(watched.id).length, requests: guardFake.requests.length })}`,
  );
  check(
    "62 连着撞同一对数字只说一条：第二次拦下时用量与线都没变，通知仍然只有那一条，假端点也仍然 0 请求",
    guardApp.notices.list(watched.id).length === 1 && guardFake.requests.length === settledRequests,
    "still one notice and no request",
    JSON.stringify({
      notices: guardApp.notices.list(watched.id).length,
      requests: guardFake.requests.length,
    }),
  );

  await writeJson(resolve(guardApp.paths.agentsDir, "guarded.json"), {
    version: 2,
    id: "guarded",
    name: "Guarded",
    modelId: "tools-model",
    permissions: { allow: { tools: ["*"], skills: [], subagents: [], mcps: [] } },
    // guard 抬到用量之上；handoff 故意压到 1（远在 21 之下），这一笔只认 guard 那一条
    tokenThresholds: { handoff: 1, guard: 1_000_000 },
  });
  await guardApp.definitions.load();
  const raised = guardApp.definitions.get("guarded");

  watched.session.push({ content: "第四句" });
  await until(
    () => guardFake.requests.length > settledRequests,
    "the turn after the line was raised",
  );
  await until(
    () => watched.session.agent.messages.at(-1)?.usage !== undefined,
    "the answer after the line was raised",
  );
  const afterRaise = watched.session.agent.messages;
  console.log(
    `guard raised -> ${JSON.stringify({ lines: { handoff: raised?.handoffThreshold, guard: raised?.guardThreshold }, requests: guardFake.requests.length, last: textOf(afterRaise.at(-1)) })}`,
  );
  check(
    "63 把线调到用量之上（1_000_000 > 21）之后同一段执行体照常跑完：假端点从 1 次请求变 2 次，那句回话进了历史",
    raised?.guardThreshold === 1_000_000 &&
      guardFake.requests.length === settledRequests + 1 &&
      afterRaise.at(-1)?.role === "assistant" &&
      textOf(afterRaise.at(-1)) === "改过线之后的回答",
    "one more request and the reply in the history",
    JSON.stringify({
      guard: raised?.guardThreshold,
      requests: guardFake.requests.length,
      last: textOf(afterRaise.at(-1)),
    }),
  );
  check(
    "64 handoff 那条线不参与判定：它被压到 1（远在用量 21 之下），这一轮照样跑完 —— 这一笔只读 guard 那一条",
    raised?.handoffThreshold === 1 && guardFake.requests.length === settledRequests + 1,
    "handoff 1 below the usage and the turn still runs",
    JSON.stringify({
      handoff: raised?.handoffThreshold,
      requests: guardFake.requests.length,
    }),
  );

  // 定义上没写那一格的那一条：读出来是认领它的模块各自给的缺省 400_000 / 800_000
  //（不是 0 —— 0 会把每一轮都拒掉；也不是核心的兜底：那两个数归 handoff / guard 两颗模块）
  const untouched = guardApp.definitions.get("all-tools");
  console.log(
    `definition lines (no such field) -> ${JSON.stringify({ handoff: untouched?.handoffThreshold, guard: untouched?.guardThreshold })}`,
  );
  check(
    "65 定义上没写那一格的那一条读出来是 handoff / guard 两颗模块各自给的缺省 400_000 / 800_000（不是 0 —— 0 会把每一轮都拒掉）",
    untouched?.handoffThreshold === 400_000 && untouched?.guardThreshold === 800_000,
    "handoff 400000 and guard 800000",
    JSON.stringify({ handoff: untouched?.handoffThreshold, guard: untouched?.guardThreshold }),
  );

  // ── 第十三段：一条投递的两个档位（急档插在两次请求之间，缓档等这一批跑完）
  // 工具跑着的时候往队列里推两条：这一拍正是「两次请求之间」，急档该在这里被取走
  const inboxFake = await startFake({
    port: 0,
    replies: [
      { toolCalls: [{ id: "p-1", name: "post_notes", arguments: "{}" }] },
      { content: "第二段请求看完了" },
      { content: "第三段请求看完了" },
    ],
  });
  fakes.push(inboxFake);
  const inboxModel = new ChatCompletionsModel({
    id: "fake-model",
    declaration: { input: ["text"], tools: true },
    baseUrl: inboxFake.url,
    apiKey: "core-tools",
  });

  let inboxAgent;
  const poster = {
    name: "post_notes",
    description: "Push one urgent and one slow entry back while the tools run",
    parameters: { type: "object", properties: {} },
    call: async () => {
      // 急档：现内核的投递只有 `send()`，要指定档位与来源就给信封（裸内容缺省是急档 + 用户来源）
      inboxAgent.send({
        content: "后台任务回来了",
        priority: "high",
        source: { kind: "system", label: "后台结果" },
      });
      // 缓档：来源是「别的会话」，那是另一个 agent 推来的
      inboxAgent.send({
        content: "排到下一批的那一句",
        priority: "low",
        source: { kind: "agent", label: "别的会话" },
      });
      return "推完了";
    },
  };
  // 判据 66/67/68（「急档插在两次请求之间」「缓档等这一批跑完」「用户自己那句只出现一次」）的驱动
  // 口径：旧机制靠一次性 agent 的「先 push 一条、再 runOnce()」—— v4 的一次性 agent 能多次投递，工具
  // 跑着的时候再推两条是合法的，那正是「两次请求之间」这一拍。现内核的一次性 agent 只收第一次投递
  // （第二次 `send()` 抛 closed），而这一段要测的行为恰恰是「工具跑着的时候又投两条进去」，所以换成
  // 常驻 agent：`new Agent({...})`、`start()` 一次、开场那句用 `send()`、等它整段跑完（回到 idle）。
  // 判据要测的行为一个字没动：两句各自按档位被取走的时机、以及开场那句的来源注释。
  inboxAgent = new Agent({ model: inboxModel, tools: [poster], lifetime: "resident" });
  inboxAgent.start();
  inboxAgent.send("开场那一句");
  await until(
    () => inboxFake.requests.length === 3 && inboxAgent.state === "idle",
    "the three inbox requests to settle",
  );
  const inboxHistory = inboxAgent.messages;

  /** 出网那一份的正文：只有文本块时方言给的是字符串，带别的块时才是分段数组 */
  const wireText = (content) =>
    typeof content === "string"
      ? content
      : (content ?? []).map((block) => (block?.type === "text" ? block.text : "")).join("");
  /** 第 n 次请求体里那几条 user 的正文 */
  const saidInRequest = (at) =>
    (inboxFake.requests[at]?.body?.messages ?? [])
      .filter((message) => message.role === "user")
      .map((message) => wireText(message.content));
  const firstSaid = saidInRequest(0);
  const secondSaid = saidInRequest(1);
  const thirdSaid = saidInRequest(2);
  console.log(`inbox requests -> ${JSON.stringify([firstSaid, secondSaid, thirdSaid])}`);

  check(
    "66 急档在两段请求之间被取走：后台那条「在第二段请求体里、不在第一段里」，正文顶上带一行来源注释（谁推的、什么时候推的）",
    inboxFake.requests.length === 3 &&
      !firstSaid.some((text) => text.includes("后台任务回来了")) &&
      secondSaid.some(
        (text) =>
          text.startsWith("// 这条消息来自 后台结果 自动推送（") &&
          text.includes("2026-") &&
          text.trimEnd().endsWith("后台任务回来了"),
      ),
    "the urgent sentence only in the second request, prefixed by the source note",
    JSON.stringify(secondSaid),
  );

  check(
    "67 缓档不插队：那一句第二段请求体里没有，等这一批跑完之后才在第三段请求体里出现",
    !secondSaid.some((text) => text.includes("排到下一批的那一句")) &&
      thirdSaid.some((text) => text.includes("排到下一批的那一句")),
    "the slow sentence only in the third request",
    JSON.stringify({ second: secondSaid, third: thirdSaid }),
  );

  check(
    "68 用户自己说的那句不带来源注释：第一段请求体里那句与投进去的正文逐字相等，历史里也没有第二份",
    firstSaid.length === 1 &&
      firstSaid[0] === "开场那一句" &&
      inboxHistory.filter((message) => message.role === "user" && textOf(message) === "开场那一句")
        .length === 1,
    "the user sentence verbatim and only once",
    JSON.stringify({ first: firstSaid, history: inboxHistory.map((message) => message.role) }),
  );
} catch (cause) {
  failures.push("the run did not finish");
  console.log(`FAIL the run did not finish: ${describe(cause)}`);
} finally {
  for (const fake of fakes) await fake.close();
  for (const server of servers) await new Promise((done) => server.close(done));
}

if (failures.length > 0) {
  console.log(`failed: ${failures.join(" | ")}`);
  process.exitCode = 1;
} else {
  console.log(`all ${checked} checks passed`);
}
