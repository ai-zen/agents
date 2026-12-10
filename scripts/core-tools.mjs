/**
 * 内核工具轮自验：不经宿主、不过线，只把 `Agent` + `ChatCompletionsModel` + 一台假端点串起来跑。
 *
 * 两段：第一段让假端点先回一次工具调用、再回正文，看历史里那四条、第二次请求体里的工具声明与
 * 工具结果、以及工具拿到的 `cwd`；第二段让工具抛错，看错误折成一条工具结果、循环照样往下走。
 * 期望与实际都打出来，任何一条不过退出码 1。
 */
import { Agent, Message } from "../packages/core/dist/index.js";
import { startFakeLlm } from "../packages/fake-llm/dist/index.js";
import { ChatCompletionsModel } from "../packages/sdk/dist/index.js";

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
    "4 假工具收到的 ctx.cwd 是进程的工作目录（会话身份要等会话域接进来那一笔）",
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
