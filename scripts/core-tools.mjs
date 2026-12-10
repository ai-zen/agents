/**
 * 内核工具轮自验：不经宿主、不过线，只把 `Agent` + `ChatCompletionsModel` + 一台假端点串起来跑。
 *
 * 两段：第一段让假端点先回一次工具调用、再回正文，看历史里那四条、第二次请求体里的工具声明与
 * 工具结果、以及工具拿到的 `cwd`；第二段让工具抛错，看错误折成一条工具结果、循环照样往下走。
 * 期望与实际都打出来，任何一条不过退出码 1。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { Agent, Message } from "../packages/core/dist/index.js";
import { startFakeLlm } from "../packages/fake-llm/dist/index.js";
import {
  App,
  ChatCompletionsModel,
  MemoryBlobs,
  MemoryStore,
  coreHandlers,
} from "../packages/sdk/dist/index.js";

/** 经会话那几组自己的一份数据根：路径只要是个绝对目录，库在内存里，不落盘 */
const TOOLS_ROOT = "/tmp/core-tools-root";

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
  return message.content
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

  const happy = await startFakeLlm({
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
  agent.push(new Message({ role: "user", content: [{ type: "text", text: "看看 README" }] }));
  const history = await agent.runOnce();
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

  const broken = await startFakeLlm({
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
  brokenAgent.push(
    new Message({ role: "user", content: [{ type: "text", text: "试试那个会炸的工具" }] }),
  );
  const brokenHistory = await brokenAgent.runOnce();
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

  const parallelFake = await startFakeLlm({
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
  parallelAgent.push(
    new Message({ role: "user", content: [{ type: "text", text: "两把一起跑" }] }),
  );
  const parallelHistory = await parallelAgent.runOnce();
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
  const plainFake = await startFakeLlm({ port: 0, reply: { content: "就这一句。" } });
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
  plainAgent.push(new Message({ role: "user", content: [{ type: "text", text: "说一句" }] }));
  const plainHistory = await plainAgent.runOnce();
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
  const fakeA = await startFakeLlm({
    port: 0,
    replies: [
      toolCall("x-1"),
      { content: "在 x 里跑完了" },
      toolCall("z-1"),
      { content: "在兜底目录里跑完了" },
    ],
  });
  const fakeB = await startFakeLlm({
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
  const AGENTS_DIR = resolve(TOOLS_ROOT, "agents");
  const ALLOW_ALL = {
    allow: { tools: ["*"], skills: ["*"], subagents: ["*"], mcps: ["*"] },
  };
  await writeJson(resolve(AGENTS_DIR, "echoer.json"), {
    id: "echoer",
    name: "Echoer",
    permissions: ALLOW_ALL,
  });

  const configDocument = {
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
  };

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => configDocument, write: async () => {} },
    paths: {
      dataRoot: TOOLS_ROOT,
      databaseFile: resolve(TOOLS_ROOT, "unused.db"),
      blobDir: resolve(TOOLS_ROOT, "assets"),
      configFile: resolve(TOOLS_ROOT, "config.json"),
      agentsDir: AGENTS_DIR,
    },
  });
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
  sessionX.push({ text: "你在哪个目录" });
  sessionY.push({ text: "你在哪个目录" });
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
  const ASSEMBLY_AGENTS_DIR = resolve(TOOLS_ROOT, "agents-assembly");
  await writeJson(resolve(ASSEMBLY_AGENTS_DIR, "allow-all.json"), {
    id: "allow-all",
    name: "Allow All",
    permissions: ALLOW_ALL,
  });
  // 没有 permissions 那一格：缺席等于一个都不放行
  await writeJson(resolve(ASSEMBLY_AGENTS_DIR, "bare.json"), { id: "bare", name: "Bare" });

  const alpha = makeSource("alpha", [
    { name: "alpha.one", dimension: "tools", tool: toolNamed("alpha.one", "from alpha") },
    { name: "alpha.two", dimension: "tools", tool: toolNamed("alpha.two", "from alpha") },
    {
      name: "alpha.needs-assets",
      dimension: "tools",
      tool: toolNamed("alpha.needs-assets", "from alpha"),
      requires: "assets",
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
      requires: "assets",
    },
    { name: "shared", dimension: "tools", tool: toolNamed("shared", "from alpha") },
  ]);
  const beta = makeSource("beta", [
    { name: "create_session", dimension: "tools", tool: toolNamed("create_session", "from beta") },
    { name: "shared", dimension: "tools", tool: toolNamed("shared", "from beta") },
    { name: "beta.skill", dimension: "skills", tool: toolNamed("beta.skill", "from beta") },
  ]);

  const assemblyApp = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => configDocument, write: async () => {} },
    paths: {
      dataRoot: TOOLS_ROOT,
      databaseFile: resolve(TOOLS_ROOT, "unused.db"),
      blobDir: resolve(TOOLS_ROOT, "assets"),
      configFile: resolve(TOOLS_ROOT, "config.json"),
      agentsDir: ASSEMBLY_AGENTS_DIR,
    },
  });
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

  const needsAssets = assembled.report.find((entry) => entry.name === "alpha.needs-assets");
  const needsImage = assembled.report.find((entry) => entry.name === "alpha.needs-image");
  check(
    '17 可用性那一趟：缺少素材域的候选是 missing-domain（domain 是 "assets"），模型收不了图的候选是 model-input（needs 是 "image"）',
    needsAssets?.why === "missing-domain" &&
      needsAssets.domain === "assets" &&
      needsImage?.why === "model-input" &&
      needsImage.needs === "image",
    'missing-domain "assets" and model-input "image"',
    JSON.stringify({ needsAssets, needsImage }),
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

  const allowedNames = Object.values(assembled.allowed.allow).flat().sort();
  const toolNames = assembled.tools.map((tool) => tool.name).sort();
  check(
    "22 allowed 与 tools 同一趟：放行的名字集合与装上的工具名字集合逐字相等",
    JSON.stringify(allowedNames) === JSON.stringify(toolNames) && toolNames.length > 0,
    JSON.stringify(toolNames),
    JSON.stringify(allowedNames),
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
  const notAllowed = bareAssembly.report.filter((entry) => entry.why === "not-allowed");
  const unavailable = bareAssembly.report.filter(
    (entry) => entry.why === "missing-domain" || entry.why === "model-input",
  );
  console.log(
    `assembly (bare definition) -> ${JSON.stringify({ tools: bareAssembly.tools.length, report: bareAssembly.report })}`,
  );
  check(
    "24 没写 permissions 的定义：装配结果里一把工具都没有（DENY_ALL），能用的候选每一条都是 not-allowed",
    bareAssembly.tools.length === 0 &&
      notAllowed.length === 6 &&
      unavailable.length === 2 &&
      bareAssembly.report.every(
        (entry) =>
          entry.why === "not-allowed" ||
          entry.why === "missing-domain" ||
          entry.why === "model-input",
      ),
    "no tool, six not-allowed and two availability rejections",
    JSON.stringify({
      tools: bareAssembly.tools.length,
      notAllowed: notAllowed.length,
      unavailable: unavailable.length,
    }),
  );
} catch (cause) {
  failures.push("the run did not finish");
  console.log(`FAIL the run did not finish: ${describe(cause)}`);
} finally {
  for (const fake of fakes) await fake.close();
}

if (failures.length > 0) {
  console.log(`failed: ${failures.join(" | ")}`);
  process.exitCode = 1;
} else {
  console.log(`all ${checked} checks passed`);
}
