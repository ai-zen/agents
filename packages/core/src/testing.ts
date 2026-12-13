/**
 * 用例用的模型方言 —— 不在包的导出里（`index.ts` 不引用它），只在测试里按路径导入。
 *
 * 它存在的理由：内核的测试要驱动「一次请求 → 一片一片事件 → 拼成消息」这条链，而这件事现在
 * 经过 `Model`。用例手里那些 OpenAI 兼容的 mock 客户端（`chat.completions.create` 交回一片
 * chunk 流）不改成事件就不会动，所以这里给一个最小的 chat 面方言，把 chunk 译成中性事件。
 *
 * 它刻意不复用 sdk 的那一族：内核的测试不该反向依赖上层包（构建上也是环）。
 */

import { AgentError } from "./AgentError.js";
import { AgentNS } from "./AgentNS.js";
import { Model, type ChatRequest, type ModelDeclaration } from "./Model.js";
import { Agent } from "./Agent.js";

/** 够用的 mock 客户端形状：只有 `chat.completions.create` */
export interface ChunkClient {
  chat: {
    completions: {
      create: (
        body: unknown,
        options?: { signal?: AbortSignal },
      ) => Promise<AsyncIterable<unknown>>;
    };
  };
}

/** 这个替身认的那一份入参：与真实传输层同样的两格（取消信号、头到手那一拍） */
interface ScriptedInit {
  readonly signal?: AbortSignal;
  readonly onopen?: () => void;
}

export class ScriptedChatModel extends Model<ScriptedInit> {
  readonly id: string;
  readonly declaration: ModelDeclaration = { input: ["text", "image"], tools: true };

  private readonly client: ChunkClient;
  /** 最近一次请求体：用例断言「发出去的是什么」时读它 */
  lastBody: Record<string, unknown> | undefined;
  /** 最近一次中性请求：用例断言「交过去的是什么」时读它 */
  lastRequest: ChatRequest | undefined;

  constructor(client: ChunkClient, options: { id?: string } = {}) {
    super();
    this.client = client;
    this.id = options.id ?? "m";
  }

  protected formatBody(request: ChatRequest): unknown {
    this.lastRequest = request;
    this.lastBody = {
      model: this.id,
      ...request.params,
      messages: request.messages.map((message) => ({
        role: message.role,
        content:
          message.content === undefined
            ? undefined
            : typeof message.content === "string"
              ? message.content
              : message.content.map((section) => ({ type: section.type })),
        tool_call_id: message.tool_call_id,
        tool_calls: message.tool_calls,
        reasoning_content: message.reasoning?.text,
        reasoning_details: message.reasoning?.receipts,
      })),
      tools: request.tools.length === 0 ? undefined : request.tools,
    };
    return this.lastBody;
  }

  protected async post(body: unknown, init?: ScriptedInit): Promise<AsyncIterable<unknown>> {
    // 替身没有真实的响应头：头到手那一刻就是这里，先报再去要数据
    init?.onopen?.();
    try {
      return await this.client.chat.completions.create(body, { signal: init?.signal });
    } catch (error) {
      return Promise.reject(this.formatError(error, "request-failed"));
    }
  }

  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta> {
    for await (const raw of stream) {
      const chunk = raw as {
        usage?: AgentNS.Usage;
        choices?: {
          finish_reason?: string | null;
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning_details?: AgentNS.ReasoningReceipt[] | null;
            tool_calls?: {
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }[];
          };
        }[];
      };

      if (chunk.usage) yield { usage: chunk.usage };

      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) {
        yield { finish_reason: choice.finish_reason as AgentNS.FinishReason };
      }

      const delta = choice?.delta;
      if (!delta) continue;

      if (typeof delta.reasoning_content == "string" && delta.reasoning_content !== "") {
        yield { reasoning: { text: delta.reasoning_content } };
      }
      if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length > 0) {
        yield { reasoning: { receipts: delta.reasoning_details } };
      }
      if (typeof delta.content == "string" && delta.content !== "") {
        yield { content: delta.content };
      }
      for (const call of delta.tool_calls ?? []) {
        yield {
          tool_calls: [
            {
              type: "function" as const,
              index: call.index ?? 0,
              ...(call.id === undefined ? {} : { id: call.id }),
              function: {
                ...(call.function?.name === undefined ? {} : { name: call.function.name }),
                ...(call.function?.arguments === undefined
                  ? {}
                  : { arguments: call.function.arguments }),
              },
            },
          ],
        };
      }
    }
  }

  protected formatError(error: unknown, code: "request-failed"): AgentError {
    if (error instanceof AgentError) return error;
    return new AgentError(code, String(error), { cause: error });
  }
}

/** 用例里最常写的那一句：一个 mock 客户端 → 一个模型实例 */
export function scriptedModel(
  client: ChunkClient,
  options: { id?: string } = {},
): ScriptedChatModel {
  return new ScriptedChatModel(client, options);
}

/**
 * 造一个 Agent（用例最常用的一句）。
 *
 * 接受旧写法的那两格（`client` + `model` 名），内部换成模型实例：用例关心的是内核行为，
 * 不必每处都写成 `new Agent({ model: scriptedModel(...) })`。
 */
export function agentOf(
  options: { client: ChunkClient; model?: string } & Omit<
    ConstructorParameters<typeof Agent>[0],
    "model"
  >,
): Agent {
  const { client, model, ...rest } = options;
  return new Agent({
    ...rest,
    model: scriptedModel(client, model === undefined ? {} : { id: model }),
  });
}
