import { describe, it, expect, vi } from "vitest";
import { scriptedModel } from "./testing.js";
import { Agent } from "./Agent.js";
import { AgentError } from "./AgentError.js";
import { AgentNS } from "./AgentNS.js";
import { Message } from "./Message.js";
import { Tool } from "./Tool.js";
import type { ToolCallContext } from "./ToolCallContext.js";
import type { ChatCompletionChunk } from "openai/resources/chat/completions";

type AnyChunk = any;

function chunk(
  delta: any,
  finish_reason: any = null,
  extra: Record<string, unknown> = {},
): AnyChunk {
  return {
    id: "chunk-1",
    object: "chat.completion.chunk",
    created: 0,
    model: "mock",
    choices: [{ index: 0, delta, finish_reason }],
    ...extra,
  };
}

/** 一段普通回答的流 */
function textStream(text: string): AnyChunk[] {
  return [chunk({ content: text }), chunk({}, "stop")];
}

/**
 * 带工具调用的流。
 *
 * 每个调用单独一片 —— 这是常见的真实形状（`applyChunk` 也认「一片带多个」并靠 `index` 归位，
 * 那种形状在 `applyChunk.test.ts` 里钉）。
 */
function toolCallStream(calls: Array<{ id: string; name: string; args?: string }>): AnyChunk[] {
  return [
    ...calls.map((call, index) =>
      chunk({
        tool_calls: [
          {
            index,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.args ?? "{}" },
          },
        ],
      }),
    ),
    chunk({}, "tool_calls"),
  ];
}

function makeStream(chunks: AnyChunk[]): AsyncIterable<ChatCompletionChunk> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c as ChatCompletionChunk;
    },
  };
}

/** 挂起流：signal 一响就结束（已 aborted 则立即结束） */
function makeHangingStream(signal?: AbortSignal): AsyncIterable<AnyChunk> {
  return {
    async *[Symbol.asyncIterator]() {
      await new Promise<void>((resolve) => {
        if (!signal || signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  };
}

/** 每一轮返回一份固定的 chunk 数组 */
function createMockClient(rounds: AnyChunk[][]) {
  let callCount = 0;
  const create = vi.fn(async (_body: any, _options: any) => {
    const data = rounds[callCount] ?? [];
    callCount++;
    return makeStream(data);
  });
  return { client: { chat: { completions: { create } } } as any, create };
}

/**
 * 等到它真的停下来：闲 且 队列空。
 *
 * 只看 `state === "idle"` 不够 —— 状态由外循环的位置决定，push 之后要等外循环头
 * 才变 `working`，所以「刚 push 完就问一次」会立刻通过。
 */
async function settled(agent: Agent): Promise<void> {
  await until(() => agent.state === "idle" && agent.inboxSize === 0);
}

/** 轮询等待条件成立（最多等 1s） */
async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("until: 超时");
    await new Promise((r) => setTimeout(r, 1));
  }
}

function makeIds() {
  let n = 0;
  return () => `id-${++n}`;
}

const user = (content: string): AgentNS.InboxInput => ({
  content,
  source: { kind: "user" },
  priority: "low",
});

/** 接一次 push，把它抛的 `AgentError` 的码交出来（没抛就是 `undefined`） */
function codeOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentError);
    return (error as AgentError).code;
  }
  return undefined;
}

describe("Agent 死活", () => {
  it("start() 的 promise 到死才 resolve", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    let resolved = false;
    const death = agent.start().then(() => (resolved = true));

    await new Promise((r) => setTimeout(r, 5));
    expect(resolved).toBe(false);

    agent.stop();
    await death;
    expect(resolved).toBe(true);
    expect(agent.state).toBe("idle");
  });

  it("重复 start / stop / kill 是空动作", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const a = agent.start();
    const b = agent.start();
    expect(a).toBe(b);

    agent.stop();
    agent.stop();
    agent.kill();
    await a;
  });
});

describe("Agent 投递", () => {
  it("push 落一条 user 消息；跑完之后自己回声（不靠等 promise）", async () => {
    const { client } = createMockClient([textStream("你好")]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });
    void agent.start();

    agent.send(user("在吗"));
    await settled(agent);

    const messages = agent.messages;
    expect(messages.map((m) => m.role)).toEqual([AgentNS.Role.User, AgentNS.Role.Assistant]);
    expect(messages[0]!.source).toEqual({ kind: "user" });
    expect(messages[1]!.content).toBe("你好");
    expect(agent.state).toBe("idle");

    agent.stop();
    await agent.start();
  });

  it("钥匙不写进 messages，只是把这一圈叫起来", async () => {
    const { client, create } = createMockClient([textStream("接着答")]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      messages: [Message.System("sys"), Message.User("已经装好的问题", { kind: "user" })],
    });
    void agent.start();

    agent.send(); // 拧钥匙：不给正文
    await settled(agent);

    expect(create).toHaveBeenCalledTimes(1);
    expect(agent.messages.map((m) => m.role)).toEqual([
      AgentNS.Role.System,
      AgentNS.Role.User,
      AgentNS.Role.Assistant,
    ]);
    expect(agent.messages.filter((m) => m.role === AgentNS.Role.User)).toHaveLength(1);

    agent.stop();
    await agent.start();
  });

  it("关门之后 push 抛 closed", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    agent.stop();
    await agent.start();

    expect(() => agent.send(user("晚了"))).toThrow(AgentError);
    try {
      agent.send(user("晚了"));
    } catch (error) {
      expect((error as AgentError).code).toBe("closed");
    }
  });

  it("kill 作废存量", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    agent.send(user("一"));
    agent.send(user("二"));
    expect(agent.inboxSize).toBe(2);

    agent.kill();
    expect(agent.inboxSize).toBe(0);

    await agent.start();
    expect(agent.messages).toHaveLength(0);
  });

  it("push 分得清「输入开关暂时关着」与「agent 已经终结」", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });
    void agent.start();

    // 暂时不收：等一等还能投
    agent.pauseInboxInput();
    expect(codeOf(() => agent.send(user("一")))).toBe("input_paused");

    agent.resumeInboxInput();
    expect(codeOf(() => agent.send(user("二")))).toBeUndefined();

    // 已经终结：再等也不会有人来取
    agent.kill();
    expect(codeOf(() => agent.send(user("三")))).toBe("closed");

    await agent.start();
  });
});

describe("Agent 流末的用量与结束原因", () => {
  /**
   * `usage` 与 `finish_reason` 不属于增量：它们是那次响应的外层字段（`AgentNS.Delta`
   * 里没有），由流处理这一侧钉到消息上，`applyChunk` 只处理那一片增量本身。
   */
  it("`usage` 与 `finish_reason` 钉在那条 assistant 消息上", async () => {
    const { client } = createMockClient([
      [
        chunk({ content: "好" }),
        chunk({}, "stop", { usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } }),
      ],
    ]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });
    void agent.start();

    agent.send(user("问一句"));
    await settled(agent);

    const assistant = agent.messages.at(-1)!;
    expect(assistant.content).toBe("好");
    expect(assistant.finish_reason).toBe(AgentNS.FinishReason.Stop);
    expect(assistant.usage).toEqual({ prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 });

    agent.stop();
    await agent.start();
  });

  it("只有 usage、没有 choices 的片（部分端点如此）照样收下用量", async () => {
    const { client } = createMockClient([
      [
        chunk({ content: "好" }),
        {
          id: "chunk-2",
          object: "chat.completion.chunk",
          created: 0,
          model: "mock",
          choices: [],
          usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
        },
      ],
    ]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });
    void agent.start();

    agent.send(user("问一句"));
    await settled(agent);

    const assistant = agent.messages.at(-1)!;
    expect(assistant.content).toBe("好");
    expect(assistant.finish_reason).toBeUndefined();
    expect(assistant.usage?.completion_tokens).toBe(2);

    agent.stop();
    await agent.start();
  });
});

describe("Agent 死亡事件", () => {
  it("没 start() 过也不吞事件：stop() 发一条 stopped，kill() 不再补一条", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const seen: string[] = [];
    agent.on("stop", () => seen.push("stop"));
    agent.on("kill", () => seen.push("kill"));

    agent.stop();
    agent.stop();
    expect(seen).toEqual(["stop"]);

    // kill() 之后不再补发 stopped：一个 agent 只有一条「死」
    agent.kill();
    agent.kill();
    expect(seen).toEqual(["stop"]);

    // 之后才 start()：外循环立刻跑到出口，但不会再报第二条
    await agent.start();
    expect(seen).toEqual(["stop"]);
  });

  it("没 start() 过就 kill()：只发一条 killed", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const seen: string[] = [];
    agent.on("stop", () => seen.push("stop"));
    agent.on("kill", () => seen.push("kill"));

    agent.kill();
    expect(seen).toEqual(["kill"]);

    await agent.start();
    agent.stop();
    expect(seen).toEqual(["kill"]);
  });

  it("先关门、后 start()：存量跑完后 state 仍然是 idle（不会卡在 working 上）", async () => {
    const { client } = createMockClient([textStream("还是答了")]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const seen: string[] = [];
    agent.on("stop", () => seen.push("stop"));

    agent.send(user("这一条还在队里"));
    agent.stop();
    // 没 start 过：`stopped` 只能由 `stop()` 当场报出
    expect(seen).toEqual(["stop"]);

    // start() 之后存量照样跑：关门只表示以后不再收，不表示排队中的不跑
    await agent.start();

    expect(agent.messages.at(-1)!.content).toBe("还是答了");
    expect(agent.state).toBe("idle");
    expect(seen).toEqual(["stop"]);
  });

  it("死在干活的中途：`killed` 回调里 state 已经是 idle，之后不再有 state:idle", async () => {
    const create = vi.fn(async (_body: any, options: any) => makeHangingStream(options?.signal));
    const agent = new Agent({
      model: scriptedModel({ chat: { completions: { create } } } as any, { id: "m" }),
      newMessageId: makeIds(),
    });

    let stateAtDeath: string | undefined;
    let idleAfterDeath = 0;
    let dead = false;
    agent.on("kill", () => {
      stateAtDeath = agent.state;
      dead = true;
    });
    agent.on("idle", () => {
      if (dead) idleAfterDeath += 1;
    });

    const death = agent.start();
    agent.send(user("慢慢来"));
    await until(() => agent.state === "working");

    agent.kill();
    await death;

    // 订阅方在「死」那一刻读到的已经是死后那一格（不是 working）
    expect(stateAtDeath).toBe("idle");
    expect(idleAfterDeath).toBe(0);
    expect(agent.state).toBe("idle");
  });

  it("关门放完血才死：`stopped` 那一刻同样是 idle，之后不再有 state:idle", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const create = vi.fn(async () => {
      await gate;
      return makeStream(textStream("答完了"));
    });
    const agent = new Agent({
      model: scriptedModel({ chat: { completions: { create } } } as any, { id: "m" }),
      newMessageId: makeIds(),
    });

    let stateAtDeath: string | undefined;
    let idleAfterDeath = 0;
    let dead = false;
    agent.on("stop", () => {
      stateAtDeath = agent.state;
      dead = true;
    });
    agent.on("idle", () => {
      if (dead) idleAfterDeath += 1;
    });

    const death = agent.start();
    agent.send(user("问一句"));
    await until(() => agent.state === "working");

    agent.stop();
    // 关门了但存量还在跑：此刻还没死，所以还没报 stopped
    expect(stateAtDeath).toBeUndefined();
    release();
    await death;

    expect(stateAtDeath).toBe("idle");
    expect(idleAfterDeath).toBe(0);
    // 存量真的跑完了才死
    expect(agent.messages.at(-1)!.content).toBe("答完了");
  });
});

describe("Agent 中断", () => {
  it("abort 有自己的事实：开关已经关着也照发（拿开关猜不出「谁按的停」）", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });
    void agent.start();

    const seen: string[] = [];
    agent.on("abort", () => seen.push("abort"));
    agent.on("inbox-output-paused", () => seen.push("inbox-output-paused"));

    agent.pauseInboxOutput();
    agent.abort();
    agent.abort();

    // 开关只有第一次翻得动，而 abort 发生两次就是两条事实
    expect(seen).toEqual(["inbox-output-paused", "abort", "abort"]);

    agent.kill();
    await agent.start();
  });

  /**
   * 本批收口了、队列里还压着一条（这里用 abort 造出这个局面：它把输出开关关上，排队的那一条
   * 因此不会被取走）。
   *
   * 这一格必须是 `queued`：报 `working` 等于说「还在跑」（阶段行会永远停在中断那一刻那一步上），
   * 报 `idle` 等于说「全干完了」（等在这段会话外面的调用方会在半截处收走结果）。
   */
  it("本批跑完、队列里还压着：报 queued；放行之后才回到 idle", async () => {
    let toolStarted = false;
    class Hanging extends Tool {
      function = { name: "hang", description: "h", parameters: {} } as any;
      async exec(ctx: ToolCallContext) {
        toolStarted = true;
        const signal = ctx.signal;
        if (signal === undefined) throw new Error("工具调用上下文里没有 signal");
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return "不该被用到";
      }
    }

    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "hang" }]),
      textStream("排队那条的回答"),
    ]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      tools: [new Hanging()],
    });
    const states: string[] = [];
    agent.on("working", () => states.push("working"));
    agent.on("queued", () => states.push("queued"));
    agent.on("idle", () => states.push("idle"));
    void agent.start();

    agent.send(user("跑个会挂住的工具"));
    await until(() => toolStarted);
    // 手上有活时又投了一句：它排在队里，等这一批跑完才被取走
    agent.send(user("排队的那一句"));
    agent.abort();

    await until(() => agent.state === "queued");
    expect(states).toEqual(["working", "queued"]);
    expect(agent.inboxSize).toBe(1);
    // 压着不等于闲着：队列没空之前不报 idle
    expect(agent.isInboxOutputPaused).toBe(true);

    // 放行之后它自己接着取走、跑完，最后落到 idle
    agent.resumeInboxOutput();
    await settled(agent);
    expect(states).toEqual(["working", "queued", "working", "idle"]);
    expect(agent.messages.some((m) => m.content === "排队那条的回答")).toBe(true);

    agent.kill();
    await agent.start();
  });
});

describe("Agent 关输入", () => {
  it("pauseInboxInput 之后投递进不来；resumeInboxInput 之后又进得来", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });
    void agent.start();

    let paused = 0;
    let resumed = 0;
    agent.on("inbox-input-paused", () => (paused += 1));
    agent.on("inbox-input-resumed", () => (resumed += 1));

    agent.pauseInboxInput();
    // 幂等：再关一次不再发事件
    agent.pauseInboxInput();
    expect(agent.isInboxInputPaused).toBe(true);
    expect(paused).toBe(1);
    expect(() => agent.send(user("进不来"))).toThrow(AgentError);

    agent.resumeInboxInput();
    agent.resumeInboxInput();
    expect(agent.isInboxInputPaused).toBe(false);
    expect(resumed).toBe(1);
    expect(() => agent.send(user("又进来了"))).not.toThrow();

    agent.kill();
    await agent.start();
  });

  it("两道开关互不相干：关输入不动排队区，关输出不动投递", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });
    void agent.start();

    agent.send(user("一"));
    agent.send(user("二"));

    agent.pauseInboxInput();
    // 关的是「还收不收」，不是「取不取」：排队区一件不动，输出开关也没翻
    expect(agent.inboxSize).toBe(2);
    expect(agent.isInboxOutputPaused).toBe(false);

    agent.pauseInboxOutput();
    agent.resumeInboxInput();
    expect(agent.isInboxOutputPaused).toBe(true);
    expect(() => agent.send(user("三"))).not.toThrow();

    agent.kill();
    await agent.start();
  });

  it("关门之后不许再开输入开关：投进去也没人取了", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    let paused = 0;
    let resumed = 0;
    agent.on("inbox-input-paused", () => (paused += 1));
    agent.on("inbox-input-resumed", () => (resumed += 1));

    agent.stop();
    // 关门本来就走过这道开关，于是事件也只有这一条（不多发）
    expect(agent.isInboxInputPaused).toBe(true);
    expect(paused).toBe(1);

    agent.resumeInboxInput();
    expect(agent.isInboxInputPaused).toBe(true);
    expect(resumed).toBe(0);

    await agent.start();
  });
});

describe("Agent 不取走", () => {
  it("abort 掐在途、从此不收件；resumeInboxOutput 之后接着跑", async () => {
    let signal: AbortSignal | undefined;
    const create = vi.fn(async (_body: any, options: any) => {
      signal = options?.signal;
      return makeHangingStream(options?.signal);
    });
    const agent = new Agent({
      model: scriptedModel({ chat: { completions: { create } } } as any, { id: "m" }),
      newMessageId: makeIds(),
    });
    void agent.start();

    agent.send(user("慢慢来"));
    await until(() => agent.state === "working");
    await until(() => signal !== undefined);

    agent.abort();
    // 输出开关已关，`state` 仍停在 `working`：两处状态不一致，这批跑完才回到 `idle`
    expect(agent.isInboxOutputPaused).toBe(true);
    expect(agent.state).toBe("working");
    expect(signal!.aborted).toBe(true);

    // 被掐断的那一条定型为 aborted，不是 error
    await until(() => agent.messages.some((m) => m.status === AgentNS.MessageStatus.Aborted));

    agent.resumeInboxOutput();
    await settled(agent);

    agent.stop();
    await agent.start();
  });
});

describe("Agent 错误", () => {
  it("请求失败：message.error 与 failed 事件是同一个实例，content 不被污染", async () => {
    const create = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const agent = new Agent({
      model: scriptedModel({ chat: { completions: { create } } } as any, { id: "m" }),
      newMessageId: makeIds(),
    });

    const failed: Array<{ error: AgentError | Error; message?: AgentNS.Message }> = [];
    agent.on("failed", (payload) => failed.push(payload));

    void agent.start();
    agent.send(user("在吗"));
    // 出错之后 state 会回到 idle：出错不终结 agent
    await settled(agent);

    const assistant = agent.messages.at(-1)!;
    expect(assistant.status).toBe(AgentNS.MessageStatus.Error);
    expect(assistant.error).toBeInstanceOf(AgentError);
    expect(assistant.error!.code).toBe("request-failed");
    expect(assistant.content).toBeUndefined();

    expect(failed).toHaveLength(1);
    expect(failed[0]!.error).toBe(assistant.error);

    agent.stop();
    await agent.start();
  });
});

describe("Agent 修复", () => {
  it("进圈开头把 aborted 的半截消息真删，并补 messageRemoved", async () => {
    const { client } = createMockClient([textStream("这次正常")]);
    const half: AgentNS.Message = new Message({
      id: "half",
      role: AgentNS.Role.Assistant,
      content: "说到一半",
      status: AgentNS.MessageStatus.Aborted,
    });
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      messages: [Message.User("问题", { kind: "user" }), half],
    });

    const removed: AgentNS.Message[] = [];
    agent.on("message-removed", ({ message }) => removed.push(message));

    void agent.start();
    agent.send(user("接着问"));
    await settled(agent);

    expect(agent.messages.some((m) => m.id === "half")).toBe(false);
    expect(removed.map((m) => m.id)).toEqual(["half"]);

    agent.stop();
    await agent.start();
  });
});

describe("Agent 工具", () => {
  it("按调用顺序写进 messages tool 消息，即使完成顺序相反", async () => {
    class Slow extends Tool {
      function = { name: "slow", description: "s", parameters: {} } as any;
      async exec(_ctx: ToolCallContext) {
        await new Promise((r) => setTimeout(r, 20));
        return "slow-done";
      }
    }
    class Fast extends Tool {
      function = { name: "fast", description: "f", parameters: {} } as any;
      async exec(_ctx: ToolCallContext) {
        return "fast-done";
      }
    }

    const { client } = createMockClient([
      toolCallStream([
        { id: "c1", name: "slow" },
        { id: "c2", name: "fast" },
      ]),
      textStream("都跑完了"),
    ]);

    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      tools: [new Slow(), new Fast()],
    });
    void agent.start();

    agent.send(user("跑两个工具"));
    await settled(agent);

    const toolMessages = agent.messages.filter((m) => m.role === AgentNS.Role.Tool);
    expect(toolMessages.map((m) => m.tool_call_id)).toEqual(["c1", "c2"]);
    expect(toolMessages.map((m) => m.content)).toEqual(["slow-done", "fast-done"]);
    expect(agent.messages.at(-1)!.content).toBe("都跑完了");

    agent.stop();
    await agent.start();
  });
});

describe("Agent 工具段里按中断", () => {
  it("工具跑到一半 abort：这一批到此为止，不再向模型要下一圈", async () => {
    let toolStarted = false;
    class Hanging extends Tool {
      function = { name: "hang", description: "h", parameters: {} } as any;
      async exec(ctx: ToolCallContext) {
        toolStarted = true;
        const signal = ctx.signal;
        // 上下文的 `signal` 是可选的：缺了它就只能干等，宁可当场炸也不要挂成超时
        if (signal === undefined) throw new Error("工具调用上下文里没有 signal");
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return "不该被用到";
      }
    }

    const { client, create } = createMockClient([
      toolCallStream([{ id: "c1", name: "hang" }]),
      textStream("接着把话说完"),
    ]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      tools: [new Hanging()],
    });
    void agent.start();

    agent.send(user("跑个会挂住的工具"));
    await until(() => toolStarted);
    agent.abort();

    await settled(agent);
    expect(create).toHaveBeenCalledTimes(1);
    expect(agent.messages.some((m) => m.content === "接着把话说完")).toBe(false);
    // 那条 tool 消息定型为 aborted，不是「跑完了」
    expect(agent.messages.find((m) => m.role === AgentNS.Role.Tool)!.status).toBe(
      AgentNS.MessageStatus.Aborted,
    );

    agent.kill();
    await agent.start();
  });
});

describe("Agent send：投递并等到空闲，但不关门", () => {
  it("跑到空闲就返回，**不关门** —— agent 还站着、还能接着跑下一趟", async () => {
    const { client, create } = createMockClient([textStream("一次性结果")]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
      messages: [Message.System("sys"), Message.User("干件事", { kind: "agent", label: "测试" })],
    });

    const messages = await agent.sendAndWait();

    expect(create).toHaveBeenCalledTimes(1);
    expect(messages.at(-1)!.content).toBe("一次性结果");
    // 不关门：输入开关还在、循环还在等下一件事（与 `runOnce` 那一步差的就是这个）
    expect(agent.isInboxInputPaused).toBe(false);
    expect(agent.started).toBe(true);
    expect(agent.state).toBe("idle");

    agent.kill();
    await agent.start();
  });

  it("「等闲」不是一步通过：这一批跑完之前不返回", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const create = vi.fn(async () => {
      await gate;
      return makeStream(textStream("迟到的结果"));
    });
    const agent = new Agent({
      model: scriptedModel({ chat: { completions: { create } } } as any, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
      messages: [Message.User("干件事", { kind: "user" })],
    });

    let returned = false;
    const done = agent.sendAndWait().then((messages) => {
      returned = true;
      return messages;
    });

    await until(() => agent.state === "working");
    // 这一批还在飞：不能假装「已经等到了」
    expect(returned).toBe(false);

    release();
    const messages = await done;
    expect(messages.at(-1)!.content).toBe("迟到的结果");

    agent.kill();
    await agent.start();
  });

  it("直接给一句话：不必拼信封，也不触发「没有燃料」那一判", async () => {
    const { client, create } = createMockClient([textStream("收到")]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
    });

    const messages = await agent.sendAndWait("看这句话");

    expect(create).toHaveBeenCalledTimes(1);
    expect(messages[0]!.content).toBe("看这句话");
    expect(messages.at(-1)!.content).toBe("收到");

    agent.kill();
    await agent.start();
  });

  it("没有燃料就抛裸 Error（与 runOnce 同一个判据）", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
    });

    await expect(agent.sendAndWait()).rejects.toThrow(/messages 是空的/);
  });

  it("常驻 agent 不许 send：常驻会话没有「等到跑完」这回事", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      messages: [Message.User("x", { kind: "user" })],
    });

    await expect(agent.sendAndWait()).rejects.toThrow(/常驻会话没有/);
  });
});

describe("Agent runOnce", () => {
  it("「等闲」不是一步通过：这一批跑完之前不会关门", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const create = vi.fn(async () => {
      await gate;
      return makeStream(textStream("一次性结果"));
    });
    const agent = new Agent({
      model: scriptedModel({ chat: { completions: { create } } } as any, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
      messages: [Message.System("sys"), Message.User("干件事", { kind: "agent", label: "测试" })],
    });

    const done = agent.runOnce();

    // 这一批真的开始了（请求在飞，状态已经是 working）……
    await until(() => agent.state === "working");
    await until(() => create.mock.calls.length === 1);
    // ……而 `runOnce` 还在等它跑完：门没关（还在等闲，不是一 push 完就一步通过）
    expect(agent.isInboxInputPaused).toBe(false);

    release();
    const messages = await done;

    expect(messages.at(-1)!.content).toBe("一次性结果");
    // 跑完才关门
    expect(agent.isInboxInputPaused).toBe(true);
  });

  it("跑一次就死，把消息交回来", async () => {
    const { client, create } = createMockClient([textStream("一次性结果")]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
      messages: [Message.System("sys"), Message.User("干件事", { kind: "agent", label: "测试" })],
    });

    const messages = await agent.runOnce();

    expect(create).toHaveBeenCalledTimes(1);
    expect(messages.at(-1)!.content).toBe("一次性结果");
    expect(() => agent.send(user("还想再来一次"))).toThrow(AgentError);
  });

  it("没有燃料就抛裸 Error", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
    });

    await expect(agent.runOnce()).rejects.toThrow(/messages 是空的/);
  });

  it("已经 start() 过就抛裸 Error", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
      messages: [Message.User("x", { kind: "user" })],
    });
    void agent.start();

    await expect(agent.runOnce()).rejects.toThrow(/只能用在还没 start/);

    agent.kill();
    await agent.start();
  });

  it("常驻 agent 不许 runOnce", async () => {
    const { client } = createMockClient([]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      messages: [Message.User("x", { kind: "user" })],
    });

    await expect(agent.runOnce()).rejects.toThrow(/lifetime/);
  });

  it("一次性 agent 开跑即关收：第二次投递抛 closed", async () => {
    let signal: AbortSignal | undefined;
    const create = vi.fn(async (_body: any, options: any) => {
      signal = options?.signal;
      return makeHangingStream(options?.signal);
    });
    const agent = new Agent({
      model: scriptedModel({ chat: { completions: { create } } } as any, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
      messages: [Message.User("干件事", { kind: "user" })],
    });

    void agent.start();
    agent.send(); // 这一次是发起它的那一次
    await until(() => agent.state === "working");

    expect(() => agent.send(user("偷偷再塞一条"))).toThrow(AgentError);

    agent.kill();
    await agent.start();
  });

  it("onToolStart 拒：tool 消息正文就是那个字符串，且补 denied 事件", async () => {
    class Echo extends Tool {
      function = { name: "echo", description: "e", parameters: {} } as any;
      async exec() {
        return "不该跑";
      }
    }
    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "echo" }]),
      textStream("好"),
    ]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      tools: [new Echo()],
    });

    const denieds: any[] = [];
    agent.on("denied", (payload) => denieds.push(payload));
    agent.use({ onToolStart: () => "这个工具现在不许用" });

    void agent.start();
    agent.send(user("跑一下"));
    await settled(agent);

    const toolMsg = agent.messages.find((m) => m.role === AgentNS.Role.Tool)!;
    // core 不给它加前缀：正文就是钩子返回的那个字符串（那句话是写给模型读的）
    expect(toolMsg.content).toBe("这个工具现在不许用");
    expect(denieds).toHaveLength(1);
    expect(denieds[0].hook).toBe("onToolStart");
    expect(denieds[0].detail.toolCall.function.name).toBe("echo");

    agent.stop();
    await agent.start();
  });

  it("未知工具走 onUnknownTool，**不**走 onToolStart", async () => {
    class Echo extends Tool {
      function = { name: "echo", description: "e", parameters: {} } as any;
      async exec() {
        return "不该跑";
      }
    }
    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "nope" }]),
      textStream("好"),
    ]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      tools: [new Echo()],
    });

    const seen: string[] = [];
    const ctxs: any[] = [];
    agent.use({
      onToolStart: () => {
        seen.push("onToolStart");
      },
      onUnknownTool: (ctx) => {
        seen.push("onUnknownTool");
        ctxs.push(ctx);
      },
    });

    void agent.start();
    agent.send(user("跑一下"));
    await settled(agent);

    // 两个钩子正交：工具不存在时只问「怎么回应它」，不问「要不要开始跑」
    expect(seen).toEqual(["onUnknownTool"]);
    expect(ctxs[0].toolCall.function.name).toBe("nope");
    // 可用工具给全了 —— 插件靠它判「某个工具在不在」，不必自己去别处捞
    expect(ctxs[0].availableTools.map((t: any) => t.function.name)).toEqual(["echo"]);

    agent.stop();
    await agent.start();
  });

  it("已知工具走 onToolStart，**不**走 onUnknownTool", async () => {
    class Echo extends Tool {
      function = { name: "echo", description: "e", parameters: {} } as any;
      async exec() {
        return "echo 的结果";
      }
    }
    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "echo" }]),
      textStream("好"),
    ]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      tools: [new Echo()],
    });

    const seen: string[] = [];
    agent.use({
      onToolStart: () => {
        seen.push("onToolStart");
      },
      onUnknownTool: () => {
        seen.push("onUnknownTool");
      },
    });

    void agent.start();
    agent.send(user("跑一下"));
    await settled(agent);

    expect(seen).toEqual(["onToolStart"]);
    const toolMsg = agent.messages.find((m) => m.role === AgentNS.Role.Tool)!;
    expect(toolMsg.content).toBe("echo 的结果");

    agent.stop();
    await agent.start();
  });

  it("onUnknownTool 返回 string：tool 消息正文就是它，denied 事件报的是 onUnknownTool", async () => {
    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "nope" }]),
      textStream("好"),
    ]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const denieds: any[] = [];
    agent.on("denied", (payload) => denieds.push(payload));
    agent.use({ onUnknownTool: () => "没有这个工具，试试 call_mcp_tool" });

    void agent.start();
    agent.send(user("跑一下"));
    await settled(agent);

    const toolMsg = agent.messages.find((m) => m.role === AgentNS.Role.Tool)!;
    expect(toolMsg.content).toBe("没有这个工具，试试 call_mcp_tool");
    expect(denieds).toHaveLength(1);
    // 如实报是哪一道门拒的（下游按这个字段统计，报错钩子名会把人引偏）
    expect(denieds[0].hook).toBe("onUnknownTool");
    expect(denieds[0].detail.toolCall.function.name).toBe("nope");

    agent.stop();
    await agent.start();
  });

  it("onUnknownTool 返回 undefined：走默认「未知工具」文案，且不发 denied", async () => {
    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "nope" }]),
      textStream("好"),
    ]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const denieds: any[] = [];
    agent.on("denied", (payload) => denieds.push(payload));
    agent.use({ onUnknownTool: () => undefined });

    void agent.start();
    agent.send(user("跑一下"));
    await settled(agent);

    const toolMsg = agent.messages.find((m) => m.role === AgentNS.Role.Tool)!;
    expect(toolMsg.content).toBe("未知工具: nope，没有找到对应的工具实现。");
    expect(denieds).toHaveLength(0);

    agent.stop();
    await agent.start();
  });

  it("未知工具 + 参数也写坏了：回给模型的是「未知工具」，**不是**「参数解析错误」", async () => {
    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "nope", args: "{这不是 JSON" }]),
      textStream("好"),
    ]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    void agent.start();
    agent.send(user("跑一下"));
    await settled(agent);

    const toolMsg = agent.messages.find((m) => m.role === AgentNS.Role.Tool)!;
    // 工具不存在优先：让它去修参数格式，等于让它去修一个根本不存在的工具的参数，永远修不好
    expect(toolMsg.content).toBe("未知工具: nope，没有找到对应的工具实现。");
    expect(toolMsg.content).not.toContain("参数解析错误");

    agent.stop();
    await agent.start();
  });

  it("onToolEnd 只对**存在的**工具发：未知工具不发（成对的钩子要成对）", async () => {
    class Echo extends Tool {
      function = { name: "echo", description: "e", parameters: {} } as any;
      async exec() {
        return "echo 的结果";
      }
    }
    // 两轮：先调一个不存在的工具，再调一个存在的 —— 同一条路上两边的表现都钉住
    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "nope" }]),
      toolCallStream([{ id: "c2", name: "echo" }]),
      textStream("好"),
    ]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      tools: [new Echo()],
    });

    const starts: string[] = [];
    const ends: string[] = [];
    agent.use({
      onToolStart: ({ toolCall }) => {
        starts.push(toolCall.tool_call.function?.name ?? "?");
      },
      onToolEnd: ({ toolCall }) => {
        ends.push(toolCall.tool_call.function?.name ?? "?");
      },
    });

    void agent.start();
    agent.send(user("跑两下"));
    await settled(agent);

    // 未知工具那一次：`onToolStart` 不该来，`onToolEnd` 也不该来（没有 start 的 end
    // 会让计时 / 配对计数 / 工具卡片这类插件收尾一件没开始的事，而且 `ctx.tool` 还是 undefined）
    expect(starts).toEqual(["echo"]);
    expect(ends).toEqual(["echo"]);

    agent.stop();
    await agent.start();
  });

  it("toolStarted 只对**存在的**工具发：未知工具不发（与 onToolStart 同一道门）", async () => {
    class Echo extends Tool {
      function = { name: "echo", description: "e", parameters: {} } as any;
      async exec() {
        return "echo 的结果";
      }
    }
    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "nope" }]),
      toolCallStream([{ id: "c2", name: "echo" }]),
      textStream("好"),
    ]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      tools: [new Echo()],
    });

    const started: string[] = [];
    agent.on("tool-start", (payload) => started.push(payload.toolCall.function?.name ?? "?"));

    void agent.start();
    agent.send(user("跑两下"));
    await settled(agent);

    // 未知工具从来没跑过：发一条 start 只会让拿它建「工具调用卡片」的订阅方凭空多一张
    expect(started).toEqual(["echo"]);

    agent.stop();
    await agent.start();
  });

  it("门钩子抛错按「拒」处理（fail-closed），并把错报成 failed", async () => {
    class Echo extends Tool {
      function = { name: "echo", description: "e", parameters: {} } as any;
      async exec() {
        return "不该跑";
      }
    }
    const { client } = createMockClient([
      toolCallStream([{ id: "c1", name: "echo" }]),
      textStream("好"),
    ]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      tools: [new Echo()],
    });

    const failed: any[] = [];
    agent.on("failed", (payload) => failed.push(payload));
    agent.use({
      onToolStart: () => {
        throw new Error("护栏写崩了");
      },
    });

    void agent.start();
    agent.send(user("跑一下"));
    await settled(agent);

    const toolMsg = agent.messages.find((m) => m.role === AgentNS.Role.Tool)!;
    expect(toolMsg.content).toContain("护栏写崩了");
    expect(failed.some((p) => String(p.error.message).includes("护栏写崩了"))).toBe(true);

    agent.stop();
    await agent.start();
  });

  it("非门钩子抛错当它没说话（fail-open），这一圈照跑", async () => {
    const { client } = createMockClient([textStream("依旧正常")]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const failed: any[] = [];
    agent.on("failed", (payload) => failed.push(payload));
    agent.use({
      onOuterLoopStart: () => {
        throw new Error("刷工具失败了");
      },
    });

    void agent.start();
    agent.send(user("说话"));
    await settled(agent);

    expect(agent.messages.at(-1)!.content).toBe("依旧正常");
    expect(failed).toHaveLength(1);

    agent.stop();
    await agent.start();
  });

  it("非门钩子返回 string 不短路：后面插件的同名钩子照样跑", async () => {
    const { client } = createMockClient([textStream("正常")]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const calls: string[] = [];
    // `onOuterLoopStart` 不是门：它返回的那个字符串没人读，不该把后面的插件跳掉
    agent.use({ onOuterLoopStart: () => "这句话没人读" });
    agent.use({
      onOuterLoopStart: () => {
        calls.push("second");
      },
    });

    void agent.start();
    agent.send(user("说话"));
    await settled(agent);

    expect(calls).toEqual(["second"]);
    expect(agent.messages.at(-1)!.content).toBe("正常");

    agent.stop();
    await agent.start();
  });

  it("inboxPending 给出还没取走的InboxEntry，且一个都不取走", () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    agent.send(user("一"));
    agent.send(); // 钥匙：没有正文

    const pending = agent.inboxPending;
    expect(pending).toHaveLength(2);
    expect(pending[0]!.content).toBe("一");
    expect(pending[1]!.content).toBeUndefined();
    expect(agent.inboxSize).toBe(2);
    expect(agent.inboxPending).toHaveLength(2);

    agent.kill();
  });

  it("inboxAdded：投进来的每一条都报一次，带的是那一条（含钥匙）", () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const added: any[] = [];
    agent.on("inbox-added", (payload) => added.push(payload));

    agent.send(user("一句"));
    agent.send(); // 钥匙：没有正文

    expect(added).toHaveLength(2);
    expect(added[0].entry.content).toBe("一句");
    expect(added[0].entry.source).toEqual({ kind: "user" });
    expect(typeof added[0].entry.createdAt).toBe("string");
    expect(added[1].entry.content).toBeUndefined();
    expect(agent.inboxPending).toHaveLength(2);

    agent.kill();
  });

  it("inboxCleared：清空时报一次，带被丢掉的那些；本来就空就什么都不报", () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const cleared: any[] = [];
    agent.on("inbox-cleared", (payload) => cleared.push(payload));

    expect(agent.clearInbox()).toEqual([]);
    expect(cleared).toHaveLength(0);

    agent.send(user("一"));
    agent.send(user("二"));
    const dropped = agent.clearInbox();

    expect(dropped).toHaveLength(2);
    expect(cleared).toHaveLength(1);
    expect(cleared[0].entries).toHaveLength(2);
    expect(cleared[0].entries[0].content).toBe("一");
    expect(cleared[0].entries[1].content).toBe("二");
    expect(agent.inboxPending).toHaveLength(0);

    agent.kill();
  });

  it("inboxTaken 在写进 messages之后报，带的是被取走的那些InboxEntry（含钥匙）", async () => {
    const { client } = createMockClient([textStream("好")]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const taken: any[] = [];
    const addedBefore: number[] = [];
    const order: string[] = [];
    agent.on("message-added", (payload) => {
      const message = (payload as { message?: AgentNS.Message }).message;
      if (message?.role === AgentNS.Role.User) order.push("message-added");
    });
    agent.on("inbox-taken", (payload) => {
      order.push("inbox-taken");
      taken.push(payload);
      // 写进 messages 必须先发生：报这一刻，消息已经在了
      addedBefore.push(agent.messages.filter((m) => m.role === AgentNS.Role.User).length);
    });

    agent.send(user("一句"));
    agent.send(); // 钥匙

    void agent.start();
    await until(() => taken.length > 0);
    await settled(agent);

    expect(taken).toHaveLength(1);
    expect(taken[0].entries).toHaveLength(2);
    expect(taken[0].entries[1].content).toBeUndefined();
    expect(addedBefore[0]).toBe(1);
    expect(order).toEqual(["message-added", "inbox-taken"]);
    expect(agent.inboxPending).toHaveLength(0);

    agent.stop();
    await agent.start();
  });
});

describe("Agent 恢复：把旧InboxEntry原样放回", () => {
  /**
   * 一条「上一次存下来」的 InboxEntry：`createdAt` 是很久以前那一刻，来源不是用户本人。
   *
   * 这两点是有意的 —— 它们正是「恢复 ≠ 投递」会被看出来的地方：投递会盖新的时间，而
   * `{kind:"user"}` 这个来源也不加注释行。
   */
  const stored: AgentNS.InboxEntryWithContent = {
    messageId: "早先那条",
    createdAt: "2026-01-02T03:04:05.000Z",
    priority: "high",
    source: { kind: "agent", label: "补测试" },
    content: [{ type: "text", text: "把测试补上" }],
  };

  it("原样放回：四个字段一个不重算，且不发 inboxAdded", () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    const added: any[] = [];
    agent.on("inbox-added", (payload) => added.push(payload));

    agent.restore([stored]);

    expect(agent.inboxPending).toEqual([stored]);
    // 恢复不是新变化：库里那一行已经在，再发 `inboxAdded` 就会插出第二行
    expect(added).toHaveLength(0);

    agent.kill();
  });

  it("放回之后被取走：写进 messages用的是存下来的 messageId 与 createdAt", async () => {
    const { client } = createMockClient([textStream("补好了")]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    void agent.start();
    agent.restore([stored]);
    await settled(agent);

    const landed = agent.messages[0]!;
    // id 用 InboxEntry 自带的那一个（客户端先画的就是它）
    expect(landed.id).toBe("早先那条");
    // 来源注释里那一刻时间是 InboxEntry 自己的 createdAt —— 不是「重启那一刻」（段序也没变：注释在前）
    const sections = landed.content as AgentNS.MessageContentSection[];
    expect(sections[0]).toMatchObject({ type: "text" });
    expect((sections[0] as { text: string }).text).toContain("2026-01-02T03:04:05.000Z");
    expect(sections[1]).toEqual({ type: "text", text: "把测试补上" });

    agent.stop();
    await agent.start();
  });

  it("顺序就是存下来的那个顺序（一条都不挪）", () => {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });

    agent.restore([
      { ...stored, messageId: "第一条", content: "第一句" },
      { ...stored, messageId: "第二条", content: "第二句" },
      // 钥匙也在放回之列：它同样是一条「当时排着、没人取走」的 InboxEntry
      { createdAt: "2026-01-02T03:04:06.000Z", priority: "low", content: undefined },
    ]);

    expect(agent.inboxPending.map((entry) => entry.content)).toEqual([
      "第一句",
      "第二句",
      undefined,
    ]);

    agent.kill();
  });

  it("该拒的三种：一次性 agent / 已经关门 / 形状不全（一条不合格就一条都不放）", () => {
    const { client } = createMockClient([]);
    const oneShot = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      lifetime: "one-shot",
    });
    // 一次性 agent 的寿命在调用栈里：没有「重启之后接着等」这回事
    expect(() => oneShot.restore([stored])).toThrow(Error);
    expect(() => oneShot.restore([stored])).not.toThrow(AgentError);

    const closed = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
    });
    closed.stop();
    expect(codeOf(() => closed.restore([stored]))).toBe("closed");

    const healthy = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
    });
    // 半截 InboxEntry：宁可当场炸，也不要把半截数据装进队列
    const broken = [
      { createdAt: "", priority: "low" as const, content: undefined },
      { createdAt: "2026-01-02T03:04:05.000Z", priority: "high" as const, content: "没有来源" },
    ] as unknown as AgentNS.InboxEntry[];
    expect(() => healthy.restore([broken[0]!])).toThrow(Error);
    expect(() => healthy.restore([broken[1]!])).toThrow(Error);
    // 好的坏的混在一起时一条都不放：队列不装半截数据，也不装「合格的另一半」
    expect(() => healthy.restore([stored, broken[0]!])).toThrow(Error);
    expect(healthy.inboxPending).toHaveLength(0);

    healthy.kill();
    void oneShot.start();
  });
});

describe("send 的三种写法", () => {
  /** 投一句，把落到队列里的那一条取回来看 */
  function entryOf(input: AgentNS.InboxInput | undefined): any {
    const { client } = createMockClient([]);
    const agent = new Agent({ model: scriptedModel(client, { id: "m" }), newMessageId: makeIds() });
    const added: any[] = [];
    agent.on("inbox-added", (payload) => added.push(payload));
    agent.send(input);
    agent.kill();
    return added[0]?.entry;
  }

  it("一句话：正文就是它，缺省是「有人现在说了一句」（high + user）", () => {
    const entry = entryOf("看一下这个");
    expect(entry.content).toBe("看一下这个");
    expect(entry.priority).toBe("high");
    expect(entry.source).toEqual({ kind: "user" });
    expect(typeof entry.messageId).toBe("string");
  });

  it("一组内容块：原样进队列（多模态不必再包一层信封）", () => {
    const blocks: AgentNS.MessageContent = [
      { type: "text", text: "这两张" },
      { type: "image_url", image_url: { url: "https://example.com/a.png" } },
    ];
    expect(entryOf(blocks).content).toEqual(blocks);
  });

  it("信封：优先级与来源照给的算，不被缺省盖掉", () => {
    const entry = entryOf({
      content: "系统说",
      priority: "low",
      source: { kind: "system", label: "cron" },
    });
    expect(entry.priority).toBe("low");
    expect(entry.source).toEqual({ kind: "system", label: "cron" });
  });

  it("什么都不给仍是拧钥匙：没有正文、优先级 low", () => {
    const entry = entryOf(undefined);
    expect(entry.content).toBeUndefined();
    expect(entry.priority).toBe("low");
  });
});

/**
 * 修历史那一步（`repair()`）会把崩溃留下的半截回答按策略改判，改判要报出去。
 *
 * 症状：进程意外退出后重启，库里那条 assistant 停在 `writing`；装载时归一成 `aborted`（这一条
 * 报了 `messageChanged`，客户端于是给它挂上「不进上下文」的标记）；用户发下一句，`repair()`
 * 按 `keep` 把它改回 `completed`。从前这一步不发事件，客户端一直挂着那个标记，而库里与
 * 内存里它早就 `completed` 了。
 */
describe("修历史：改判的那几条要报 messageChanged", () => {
  /** 崩溃留下的半截：`aborted` + 已经吐出来的一段正文 */
  function partial(): AgentNS.Message {
    return new Message({
      id: "m-partial",
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Aborted,
      content: "已经吐出来的半截",
    });
  }

  it("keep：半截回答改回 completed，并补报一条 messageChanged", async () => {
    const { client } = createMockClient([textStream("接着说完了")]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      messages: [partial()],
      abortedMessageStrategy: "keep",
    });

    const changed: AgentNS.Message[] = [];
    agent.on("message-changed", ({ message }) => changed.push(message));

    void agent.start();
    agent.send(user("继续"));
    await settled(agent);

    const report = changed.find((message) => message.id === "m-partial");
    expect(report?.status).toBe(AgentNS.MessageStatus.Completed);
    expect(agent.messages.some((message) => message.id === "m-partial")).toBe(true);

    agent.stop();
    await agent.start();
  });

  it("drop：半截回答真删并报 messageRemoved（本来就有，钉住不变）", async () => {
    const { client } = createMockClient([textStream("接着说完了")]);
    const agent = new Agent({
      model: scriptedModel(client, { id: "m" }),
      newMessageId: makeIds(),
      messages: [partial()],
      abortedMessageStrategy: "drop",
    });

    const removed: string[] = [];
    agent.on("message-removed", ({ message }) => removed.push(message.id));

    void agent.start();
    agent.send(user("继续"));
    await settled(agent);

    expect(removed).toEqual(["m-partial"]);
    expect(agent.messages.some((message) => message.id === "m-partial")).toBe(false);

    agent.stop();
    await agent.start();
  });
});
