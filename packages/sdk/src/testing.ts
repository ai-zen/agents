/**
 * 用例用的模型桩 —— 不在包的导出里（`index.ts` 不引用它），只在测试里按路径导入。
 *
 * 内核的用例自己有 `ScriptedChatModel`（那边要真的驱动 chunk 流），这一份更轻：sdk 的用例
 * 大多只关心「装配出来的东西对不对」「插件在钩子里看到了什么」，不需要真的解流。
 *
 * `requests` 记下每一次交过来的中性请求，用例据此断言「发出去的是什么」。
 */

import {
  Agent,
  AgentError,
  Model,
  type ChatParams,
  type ChatRequest,
  type ModelDeclaration,
  type ModelEvent,
} from "@ai-zen/agents-core";

import { DeepSeekChatCompletionsModel } from "./models/dialects.js";

export class StubModel extends Model {
  readonly id: string;
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  /** 每一次交过来的中性请求 */
  readonly requests: ChatRequest[] = [];
  /** 这一次要交回的事件；给空数组就是「一句话都没说」 */
  events: ModelEvent[] = [];

  constructor(options: { id?: string; events?: ModelEvent[] } = {}) {
    super();
    this.id = options.id ?? "test-model";
    this.events = options.events ?? [];
  }

  async *run(request: ChatRequest): AsyncIterable<ModelEvent> {
    this.requests.push(request);
    yield* this.events;
  }

  // 以下三个钩子这一份桩不用：`run` 被整体重写了
  protected formatBody(): unknown {
    return {};
  }

  protected async post(): Promise<AsyncIterable<unknown>> {
    return (async function* () {})();
  }

  protected async *formatStream(): AsyncIterable<ModelEvent> {}

  protected formatError(error: unknown): AgentError {
    return error instanceof AgentError ? error : new AgentError("request-failed", String(error));
  }
}

/**
 * 一个真的会解流的模型：把 mock 客户端交回的 chunk 流译成中性事件。
 *
 * sdk 的用例大都是「给一段 chunk 流，看内核拼出什么」，这条路上必须有个真的族在跑；
 * 用 deepseek 那个方言是因为它与 chat 面的基础形状一致。
 */
export function chunkModel(client: unknown, id = "test-model"): Model {
  return new DeepSeekChatCompletionsModel({
    id,
    wireName: id,
    declaration: { input: ["text", "image"], tools: true },
    client: client as never,
  });
}

/** 造一个 Agent：接受旧写法的 `client` + `model` 名，内部换成会解流的模型 */
export function agentOf(
  options: { client: unknown; model?: string } & Record<string, unknown>,
): Agent {
  const { client, model, ...rest } = options;
  return new Agent({
    ...(rest as object),
    model: chunkModel(client, typeof model === "string" ? model : "test-model"),
  } as never);
}

/** 用例里最常写的那一句：一个模型桩 */
export function stubModel(options: { id?: string; events?: ModelEvent[] } = {}): StubModel {
  return new StubModel(options);
}

/** 一次什么都不做的内循环上下文（插件用例只关心 `agent` 与 `request`） */
export function stubInnerLoopContext(agent: unknown, params: ChatParams = {}) {
  return {
    agent,
    request: { params, messages: [], tools: [] },
  } as never;
}
