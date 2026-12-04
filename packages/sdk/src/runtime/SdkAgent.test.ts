import { describe, it, expect, vi } from "vitest";
import { chunkModel, stubModel } from "../testing.js";
import { AgentNS, Tool, Message } from "@ai-zen/agents-core";
import type { AgentPlugin } from "@ai-zen/agents-core";
import { SdkAgent } from "./SdkAgent.js";
import { CallbackTool } from "@ai-zen/agents-core";
import { sendRound } from "../test-support/agent-round.js";

type AnyChunk = any;

/** 构造一个流式 chunk */
function chunk(delta: any, finish_reason: any = null): AnyChunk {
  return {
    id: "chunk-1",
    object: "chat.completion.chunk",
    created: 0,
    model: "mock",
    choices: [{ index: 0, delta, finish_reason }],
  };
}

/** 结束 chunk */
function stopChunk(): AnyChunk {
  return chunk({}, "stop");
}

/** 创建 Mock OpenAI client（返回固定回复） */
function createMockClient(rounds: AnyChunk[][] = [[chunk({ content: "回复" }), stopChunk()]]) {
  let callCount = 0;
  const create = vi.fn(async (_body?: any, _options?: any) => {
    const data = rounds[callCount] ?? [];
    callCount++;
    return {
      async *[Symbol.asyncIterator]() {
        for (const c of data) yield c;
      },
    };
  });
  return { chat: { completions: { create } } } as any;
}

/** 最小 Scope mock —— SdkAgent 仅持有引用，测试不触发其能力管线 */
function mockScope() {
  return {} as any;
}

function createTestAgent(opts?: {
  client?: any;
  messages?: any[];
  tools?: any[];
  scope?: any;
}): SdkAgent {
  const messages = opts?.messages ?? [Message.System("You are a helper.")];
  return new SdkAgent({
    scope: opts?.scope ?? mockScope(),
    definition: {
      tokenThresholds: { handoff: 400_000, guard: 800_000 },
      id: "test-agent",
      name: "Test Agent",
      messages: [Message.System("You are a helper.")],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    // 用真的 chat 面方言包住 mock 客户端：这些用例要的是「chunk 流 → 消息」这条链
    model: chunkModel(opts?.client ?? createMockClient(), "test-model"),
    client: opts?.client ?? createMockClient(),
    messages,
    tools: opts?.tools ?? [],
  });
}

/**
 * 带配置的 Scope —— `useModel` 要经过 `createModel`，它会去 `config.models` / `config.endpoints`
 * 里装配 client。这里给两份模型、一个端点：换过去之后能断言「换的确实是另一份」。
 */
function modelScope() {
  return {
    config: {
      models: [
        {
          id: "model-a",
          name: "模型甲",
          endpointId: "endpoint-1",
          family: "deepseek-chat",
          modelName: "api-model-a",
          tokenThresholds: { handoff: 100, guard: 150 },
          defaultParams: { temperature: 0.7 },
        },
        {
          id: "model-b",
          name: "模型乙",
          endpointId: "endpoint-1",
          family: "deepseek-chat",
          modelName: "api-model-b",
          tokenThresholds: { handoff: 200, guard: 300 },
          defaultParams: { temperature: 0.1 },
        },
      ],
      endpoints: [
        { id: "endpoint-1", name: "本地端点", baseUrl: "http://127.0.0.1:1/v1", apiKey: "test" },
      ],
    },
  } as any;
}

describe("SdkAgent", () => {
  it("构造时携带 scope / definition（含 permissions）", () => {
    const scope = mockScope();
    const agent = new SdkAgent({
      scope,
      definition: {
        tokenThresholds: { handoff: 400_000, guard: 800_000 },
        id: "t",
        name: "T",
        messages: [],
        permissions: { tools: { allow: ["read"] } },
        createdAt: "",
        updatedAt: "",
      },
      model: stubModel({ id: "m" }),
    });

    expect(agent.scope).toBe(scope);
    expect(agent.definition.id).toBe("t");
    expect(agent.definition.permissions?.tools).toEqual({ allow: ["read"] });
    expect(agent.model.id).toBe("m");
  });

  /**
   * 一次调用钉住三个字段都换了、定义上的 `modelId` 也换了，而记忆一个字节没动。
   *
   * 前两件事是「下一次请求按新的走」（请求体在发请求那一刻从这三格拼出来），第三件事是
   * 「换模型不等于杀 Agent」：真正被换掉的只有构造参议。
   */
  it("useModel 就地刷新：client / model / modelConfig 与定义上的 modelId 一起换，记忆不动", () => {
    const agent = createTestAgent({ scope: modelScope() });
    agent.messages.push(new Message({ role: AgentNS.Role.User, content: "重说一遍" }));
    const before = JSON.stringify(agent.messages);
    const previousClient = agent.client;
    const sameDefinition = agent.definition;

    agent.useModel("model-b", { reasoningLevel: "high" });

    expect(agent.client).not.toBe(previousClient);
    expect(agent.model.id).toBe("model-b");
    // 模型出厂参数与传进来的那一份浅合并（与构造时同一个函数）
    expect(agent.params).toEqual({ temperature: 0.1, reasoningLevel: "high" });
    expect(agent.definition.modelId).toBe("model-b");
    // 改的是对象里的字段，不是那一格本身
    expect(agent.definition).toBe(sameDefinition);
    // 记忆一个字节没动
    expect(JSON.stringify(agent.messages)).toBe(before);

    // 不给参数时也不留上一份：`modelConfig` 就是新模型自己的出厂参数
    agent.useModel("model-a");
    expect(agent.model.id).toBe("model-a");
    expect(agent.params).toEqual({ temperature: 0.7 });
    expect(agent.definition.modelId).toBe("model-a");
  });

  describe("use() / init()（继承 Core 插件机制）", () => {
    it("可以注册插件", () => {
      const agent = createTestAgent();
      const plugin: AgentPlugin = { onInit: vi.fn() };
      agent.use(plugin);
      expect((agent as any)._plugins).toHaveLength(1);
    });

    it("依次调用所有插件的 onInit", async () => {
      const agent = createTestAgent();
      const order: number[] = [];
      const p1: AgentPlugin = {
        onInit: vi.fn(async () => {
          order.push(1);
        }),
      };
      const p2: AgentPlugin = {
        onInit: vi.fn(async () => {
          order.push(2);
        }),
      };

      agent.use(p1);
      agent.use(p2);
      await agent.init();

      expect(order).toEqual([1, 2]);
    });

    it("插件 onInit 抛错时 init 抛出错误", async () => {
      const agent = createTestAgent();
      const plugin: AgentPlugin = {
        onInit: async () => {
          throw new Error("Init failed");
        },
      };
      agent.use(plugin);
      await expect(agent.init()).rejects.toThrow("Init failed");
    });
  });

  describe("一轮（push + start）— 插件钩子（真实流程 + mock client）", () => {
    it("按顺序执行 onInnerLoopStart → 消息处理 → onOuterLoopEnd", async () => {
      const client = createMockClient([[chunk({ content: "ok" }), stopChunk()]]);
      const agent = createTestAgent({ client });
      const callOrder: string[] = [];

      agent.use({
        onOuterLoopStart: async () => {
          callOrder.push("outerLoopStart");
        },
        onInnerLoopStart: async () => {
          callOrder.push("innerLoopStart");
        },
        onOuterLoopEnd: async () => {
          callOrder.push("outerLoopEnd");
        },
      });

      await sendRound(agent, "hello");

      expect(callOrder).toEqual(["outerLoopStart", "innerLoopStart", "outerLoopEnd"]);
      expect(agent.messages.at(-1)!.status).toBe(AgentNS.MessageStatus.Completed);
    });

    it("onInnerLoopStart 收到 InnerLoopContext（agent / request.messages）", async () => {
      const agent = createTestAgent();
      const onInnerLoopStart = vi.fn();
      agent.use({ onInnerLoopStart });

      await sendRound(agent, "hello");

      expect(onInnerLoopStart).toHaveBeenCalledTimes(1);
      const ctx = onInnerLoopStart.mock.calls[0]![0] as any;
      expect(ctx.agent).toBe(agent);
      // request 是这次要发出去的中性请求：消息已经按可见性筛好，模型那一侧再投影
      expect(Array.isArray(ctx.request.messages)).toBe(true);
      expect(ctx.request.messages.length).toBeGreaterThan(0);
    });

    it("onInnerLoopStart 能改请求体里的 messages（Asset还原走的就是这一缝）", async () => {
      const client = createMockClient([[chunk({ content: "ok" }), stopChunk()]]);
      const agent = createTestAgent({ client });

      agent.use({
        onInnerLoopStart: (ctx) => {
          // 把「库里的引用」换成真东西：这里只是把它换成一个标记串
          ctx.request.messages = [Message.User("REWRITTEN")];
        },
      });

      await sendRound(agent, "hello");

      // 真发出去的那份请求体用的是改过之后的消息，而 agent.messages 没被改
      const sentBody = client.chat.completions.create.mock.calls[0]![0];
      expect(sentBody.messages).toEqual([{ role: "user", content: "REWRITTEN" }]);
      expect(agent.messages.some((m) => m.content === "REWRITTEN")).toBe(false);
    });

    it("多个插件按注册顺序执行钩子", async () => {
      const agent = createTestAgent();
      const order: number[] = [];
      agent.use({
        onInnerLoopStart: async () => {
          order.push(1);
        },
      });
      agent.use({
        onInnerLoopStart: async () => {
          order.push(2);
        },
      });
      agent.use({
        onInnerLoopStart: async () => {
          order.push(3);
        },
      });

      await sendRound(agent, "hi");

      expect(order).toEqual([1, 2, 3]);
    });

    it("onInnerLoopStart 返回字符串 = 拒这一圈：请求没发出去、历史里也不留占位", async () => {
      const client = createMockClient([[chunk({ content: "ok" }), stopChunk()]]);
      const agent = createTestAgent({ client });
      const denied: string[] = [];
      agent.on("denied", (event) => denied.push(event.reason));

      agent.use({ onInnerLoopStart: () => "not this round" });

      const before = agent.messages.length;
      await sendRound(agent, "hello");

      expect(client.chat.completions.create).not.toHaveBeenCalled();
      // 只有那条 user 消息（拒发生在造 assistant 占位之前，不会留下幽灵消息）
      expect(agent.messages.length).toBe(before + 1);
      expect(denied).toEqual(["not this round"]);
    });
  });

  describe("一轮 — 插件 onToolStart 钩子", () => {
    it("任一插件返回字符串即拒绝（短路），全部放行则执行", async () => {
      const denyTool = new CallbackTool({
        function: {
          name: "blockedTool",
          description: "被插件拒绝的工具",
          parameters: { type: "object", properties: {} },
        },
        callback: vi.fn(() => "不应执行"),
      });

      const client = createMockClient([
        [
          chunk({
            tool_calls: [
              {
                index: 0,
                id: "1",
                type: "function",
                function: { name: "blockedTool", arguments: "{}" },
              },
            ],
          }),
          chunk({}, "tool_calls"),
        ],
        [chunk({ content: "已处理" }), stopChunk()],
      ]);

      const agent = createTestAgent({ client, tools: [denyTool] });
      agent.use({
        onToolStart: ({ toolCall }) =>
          toolCall.tool_call.function?.name === "blockedTool"
            ? "Plugin rejected: not allowed"
            : undefined,
      });

      await sendRound(agent, "hi");

      expect(denyTool.callback).not.toHaveBeenCalled();
      const toolResult = agent.messages.find((m) => m.role === AgentNS.Role.Tool)!;
      expect(toolResult.content).toContain("Plugin rejected");
    });

    it("插件 onToolStart 收到同一个 ToolCallContext 实例", async () => {
      const tool = new CallbackTool({
        function: {
          name: "okTool",
          description: "正常工具",
          parameters: { type: "object", properties: {} },
        },
        callback: (_args: any, ctx: any) => {
          execCtx = ctx;
          return "ok";
        },
      });
      let hookCtx: any;
      let execCtx: any;

      const client = createMockClient([
        [
          chunk({
            tool_calls: [
              {
                index: 0,
                id: "1",
                type: "function",
                function: { name: "okTool", arguments: "{}" },
              },
            ],
          }),
          chunk({}, "tool_calls"),
        ],
        [chunk({ content: "完成" }), stopChunk()],
      ]);

      const agent = createTestAgent({ client, tools: [tool] });
      agent.use({
        onToolStart: ({ toolCall }) => {
          hookCtx = toolCall;
          return undefined;
        },
      });

      await sendRound(agent, "hi");

      expect(hookCtx).toBeDefined();
      expect(execCtx).toBeDefined();
      expect(hookCtx).toBe(execCtx);
    });
  });
});
