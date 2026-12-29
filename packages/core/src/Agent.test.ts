import { describe, expect, it } from "vitest";

import { Agent } from "./Agent.js";
import { AgentNS } from "./AgentNS.js";
import { Model, type ChatRequest, type ModelDeclaration } from "./Model.js";
import type { Tool } from "./Tool.js";

type Round = (
  request: ChatRequest,
  init?: { signal?: AbortSignal; onopen?: () => void },
) => AsyncIterable<AgentNS.Delta>;

class ScriptedModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "scripted";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  readonly requests: ChatRequest[] = [];

  constructor(private readonly rounds: readonly Round[]) {
    super();
  }

  async *run(
    request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    this.requests.push(request);
    const round = this.rounds[this.requests.length - 1];
    if (round === undefined) {
      yield { content: "剧本用完了" };
      return;
    }
    yield* round(request, init);
  }

  protected formatBody(): unknown {
    throw new Error("ScriptedModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("ScriptedModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("ScriptedModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

function callOf(id: string, name: string): AgentNS.ToolCall {
  return {
    index: 0,
    id,
    type: "function",
    function: { name, arguments: "{}" },
  };
}

function calling(...calls: AgentNS.ToolCall[]): Round {
  return async function* () {
    yield { tool_calls: calls.map((call, index) => ({ ...call, index })) };
  };
}

function saying(text: string): Round {
  return async function* () {
    yield { content: text };
  };
}

function breakingOff(...calls: AgentNS.ToolCall[]): Round {
  return async function* (_request, init) {
    yield { tool_calls: calls.map((call, index) => ({ ...call, index })) };
    if (init?.signal?.aborted === true) throw new Error("这次请求被中止了");
    await new Promise<never>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("这次请求被中止了")), {
        once: true,
      });
    });
  };
}

function failing(message: string): Round {
  return async function* () {
    throw new Error(message);
  };
}

function toolOf(name: string, call: Tool["call"]): Tool {
  return { name, description: name, parameters: { type: "object", properties: {} }, call };
}

function nextIdle(agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const off = agent.on("idle", () => {
      off();
      resolve();
    });
  });
}

describe("四态在 Agent 里各落成什么", () => {
  it("正常返回是 completed，抛错是 error，未发起的调用没有结果行，两者都进下一轮请求", async () => {
    const model = new ScriptedModel([
      calling(callOf("call-ok", "ok"), callOf("call-boom", "boom")),
      saying("收尾"),
    ]);
    const agent = new Agent({
      model,
      lifetime: "one-shot",
      tools: [
        toolOf("ok", async () => "结果 1"),
        toolOf("boom", async () => {
          throw new Error("炸了");
        }),
      ],
    });

    const messages = await agent.sendAndWait("来");
    expect(messages.map((message) => `${message.role}:${message.status ?? ""}`)).toEqual([
      "user:completed",
      "assistant:completed",
      "tool:completed",
      "tool:error",
      "assistant:completed",
    ]);
    expect(messages[2]?.content).toBe("结果 1");
    expect(messages[3]?.content).toBe("tool boom failed: 炸了");

    const sent = model.requests[1]?.messages ?? [];
    expect(sent.map((message) => `${message.role}:${message.status}`)).toEqual([
      "user:completed",
      "assistant:completed",
      "tool:completed",
      "tool:error",
    ]);
    expect(sent.filter((message) => message.role === AgentNS.Role.Tool)).toHaveLength(2);
  });

  it("模型没发起调用：历史里不出现任何工具结果行", async () => {
    const model = new ScriptedModel([saying("直接回答")]);
    const agent = new Agent({
      model,
      lifetime: "one-shot",
      tools: [toolOf("ok", async () => "x")],
    });

    const messages = await agent.sendAndWait("来");
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
  });
});

describe("被中断的回合", () => {
  it("工具执行中被用户取消：结果标 abort 并写明理由，下一轮请求带着它出去", async () => {
    const model = new ScriptedModel([calling(callOf("call-1", "hang")), saying("收到")]);
    const agent = new Agent({
      model,
      tools: [toolOf("hang", () => new Promise<string>(() => {}))],
    });
    agent.start();

    try {
      const started = new Promise<void>((resolve) => {
        agent.on("tool-start", () => resolve());
      });
      const stopped = nextIdle(agent);
      agent.send("来");
      await started;
      agent.abort();
      await stopped;

      const [, assistant, result] = agent.messages;
      expect(assistant?.role).toBe("assistant");
      expect(assistant?.status).toBe(AgentNS.MessageStatus.Completed);
      expect(result?.role).toBe("tool");
      expect(result?.status).toBe(AgentNS.MessageStatus.Aborted);
      expect(result?.content).toBe("the user interrupted the session");

      agent.resumeInboxOutput();
      const answered = nextIdle(agent);
      agent.send("继续");
      await answered;

      const sent = model.requests[1]?.messages ?? [];
      expect(sent.map((message) => `${message.role}:${message.status ?? ""}`)).toEqual([
        "user:completed",
        "assistant:completed",
        "tool:abort",
        "user:completed",
      ]);
    } finally {
      agent.kill();
    }
  });

  it("流在吐出 tool_calls 后被中断：助手保持 abort、工具没跑、缺的结果以 abort 补上并跟着出去", async () => {
    const calls: string[] = [];
    const model = new ScriptedModel([breakingOff(callOf("call-1", "slow")), saying("收尾")]);
    const agent = new Agent({
      model,
      tools: [
        toolOf("slow", async () => {
          calls.push("slow");
          return "不该跑到这里";
        }),
      ],
    });
    agent.start();

    try {
      const off = agent.on("delta", ({ chunk }) => {
        if ((chunk as AgentNS.Delta).tool_calls !== undefined) agent.abort();
      });
      const stopped = nextIdle(agent);
      agent.send("来");
      await stopped;
      off();

      expect(calls).toEqual([]);
      expect(agent.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
      expect(agent.messages[1]?.status).toBe(AgentNS.MessageStatus.Aborted);

      agent.resumeInboxOutput();
      const answered = nextIdle(agent);
      agent.send("继续");
      await answered;

      const [, , result] = agent.messages;
      expect(result?.role).toBe("tool");
      expect(result?.status).toBe(AgentNS.MessageStatus.Aborted);
      expect(result?.content).toBe("the user interrupted the session");
      expect(result?.tool_call_id).toBe("call-1");

      const sent = model.requests[1]?.messages ?? [];
      expect(sent.map((message) => `${message.role}:${message.status ?? ""}`)).toEqual([
        "user:completed",
        "assistant:abort",
        "tool:abort",
        "user:completed",
      ]);
    } finally {
      agent.kill();
    }
  });

  it("模型读流抛错：助手标 error（stream-failed）但不进下一轮请求", async () => {
    const model = new ScriptedModel([failing("网络断了"), saying("好")]);
    const agent = new Agent({ model });
    agent.start();

    try {
      const stopped = nextIdle(agent);
      agent.send("来");
      await stopped;

      const failed = agent.messages[1];
      expect(failed?.status).toBe(AgentNS.MessageStatus.Error);
      expect(failed?.error?.code).toBe("stream-failed");

      const answered = nextIdle(agent);
      agent.send("重试");
      await answered;

      const sent = model.requests[1]?.messages ?? [];
      expect(sent.map((message) => `${message.role}:${message.content}`)).toEqual([
        "user:来",
        "user:重试",
      ]);
    } finally {
      agent.kill();
    }
  });
});
