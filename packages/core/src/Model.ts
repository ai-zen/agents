/**
 * 模型适配的契约 —— 内核只认这一份。
 *
 * 一个模型对内核只暴露三样东西：它是谁（`id`）、它有什么数值与能力（`declaration`）、
 * 以及「发一次请求，把结果一片一片交回来」（`run`）。其余全是实现细节：请求体长什么样、
 * 走哪个路径、流怎么解析、错误信封怎么认，内核一概不知道，也不该知道。
 *
 * ## 为什么是模板方法而不是一个裸函数
 *
 * 三件事在所有方言里的先后次序是固定的：拼 body → 发 → 解流。变的只有这三步的内容。
 * 于是 `run` 由基类写一遍，子类只填 `formatBody` / `post` / `formatStream`。
 *
 * 信封本身（`messages` 还是 `input`）不进基类：chat 面与 Responses 面的骨架不同，不是字段
 * 改名。族基类各写一份 `formatBody`，族内部再把参数、消息、工具、用量拆成自己的帮手方法，
 * 供应商方言覆盖那些帮手方法。
 *
 * ## 内核不知道的东西
 *
 * 一周前的实现里，内核知道 `choices[0].delta`、知道 `stream_options.include_usage`、知道
 * `prompt_tokens_details`。现在这些都在族里：内核只看到 `ModelEvent`。
 */

import { AgentError } from "./AgentError.js";
import type { AgentNS } from "./AgentNS.js";

/**
 * 思考档位。封闭集合，取自 models.dev 的 `reasoning_options`（9796 个模型里只出现
 * `effort` / `toggle` / `budget_tokens` 三种形态，这一格是 `effort` 那一种的取值）。
 *
 * 某个模型支持哪几档写在 `declaration.reasoning.levels` 里；不在那张表里的档位不许发出去。
 */
export const REASONING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

/**
 * 一次请求的可调参数。
 *
 * 封闭语义表：这里每出现一格，都是「应用层要选的东西」。厂商键（`reasoning_effort` /
 * `thinking` / `max_completion_tokens` / `provider_options`）一律不进这一层，由方言翻译。
 */
export interface ChatParams {
  /** 这次最多要多少输出 token；方言负责翻成 `max_tokens` 或 `max_output_tokens` */
  maxOutputTokens?: number;
  /** 这次要不要思考、想多深；方言负责翻成开关、档位或 token 预算 */
  reasoningLevel?: ReasoningLevel;
  temperature?: number;
  stop?: string[];
}

/** 一次请求：对谁、说什么、能调什么 */
export interface ChatRequest {
  params: ChatParams;
  /** 内核的消息，原样交过来；按目标重排是模型这一侧的事 */
  messages: readonly AgentNS.Message[];
  tools: readonly AgentNS.ToolDefine[];
}

/**
 * 模型这一侧交回内核的东西。
 *
 * 五种事件覆盖了三族的全部产出：正文、思考（明文与凭证两半）、工具调用、用量、结束原因。
 * 一片一行，不攒成「响应」：内核那边也是就地往消息上拼，中间多一层转述对象只会让两边漂。
 */
export type ModelEvent =
  | { kind: "text"; text: string }
  | {
      kind: "reasoning";
      /** 明文思考的这一片（有的族只给凭证，那就只有 `receipts`） */
      text?: string;
      /** 厂商要求原样回传的凭证；内核不解释里面任何字段 */
      receipts?: AgentNS.ReasoningReceipt[];
    }
  | {
      kind: "toolCall";
      /** 同一次响应里的第几个调用（并行调用靠它归位） */
      index: number;
      id?: string;
      name?: string;
      /** 参数是流式的，一片一段；拼起来才是完整的 JSON */
      arguments?: string;
    }
  | { kind: "usage"; usage: AgentNS.Usage }
  | { kind: "finish"; reason: AgentNS.FinishReason };

/**
 * 模型的数值与能力。
 *
 * 只放事实。「能不能这样发」不是事实，是判据：某个档位不在 `levels` 里就是不能用，没有
 * 单独的 `canDisableThinking` 这类开关。
 */
export interface ModelDeclaration {
  /** 上下文窗口（token） */
  contextWindow?: number;
  /** 单次输出的上限（token） */
  maxOutputTokens?: number;
  /** 能收哪些模态 */
  input: ("text" | "image" | "file")[];
  /** 会不会发工具调用 */
  tools: boolean;
  /** 可选的思考档位；没有这一格就是不可调 */
  reasoning?: { levels: ReasoningLevel[] };
  /** 思考以什么形式回到客户端 */
  reasoningVisibility?: "text" | "summary" | "encrypted";
}

/**
 * 一个模型。子类只填三个钩子，`run` 不重写。
 */
export abstract class Model {
  /** 配置里那把钥匙（`config.models` 的 id）：推理凭证按它判断能不能回传 */
  abstract readonly id: string;

  abstract readonly declaration: ModelDeclaration;

  /**
   * 发一次请求，把结果一片一片交回来。
   *
   * 错误分两类，由「有没有交出过事件」区分：第一片之前出错是请求失败（连不上、被拒、401），
   * 之后出错是流失败（断了、解析不了）。调用方据此把错误落到那条消息上，不必知道是哪一步。
   */
  async *run(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    const stream = await this.post(this.formatBody(request), signal);
    yield* this.formatStream(stream);
  }

  /** 中性请求 → 这一面的请求体（信封由族给） */
  protected abstract formatBody(request: ChatRequest): unknown;

  /**
   * 把请求体发出去，交回原始的一片一片。
   *
   * 返回的是「原始流」而不是解好的事件：解析归 `formatStream`，两件事分开才测得动。
   * 出错时抛 `AgentError`（信封在这一层认，因为只有方言知道错误长什么样）。
   */
  protected abstract post(
    body: unknown,
    signal?: AbortSignal,
  ): Promise<AsyncIterable<unknown>>;

  /** 原始流 → 中性事件 */
  protected abstract formatStream(stream: AsyncIterable<unknown>): AsyncIterable<ModelEvent>;

  /** 把任意来路的错误收成 `AgentError`（方言自己认信封） */
  protected abstract formatError(error: unknown, code: "request-failed"): AgentError;
}
