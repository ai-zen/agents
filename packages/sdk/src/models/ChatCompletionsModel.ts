/**
 * chat-completions 这一族 —— 326 家里有 285 家说这个形状。
 *
 * 这一族自己写 `formatBody` 的信封（`model` / `messages` / `tools` / `stream` /
 * `stream_options`），把里面三块拆成帮手方法交给方言覆盖：`formatParams`（参数怎么写）、
 * `formatMessages`（消息怎么摆）、`formatTools`（工具怎么摆）。流那一侧同理：
 * `formatStream` 用 `formatUsage` 与 `formatFinishReason` 把 chunk 译成中性事件。
 *
 * 这一面唯一的结构性约束：工具消息只收文本段（OpenAI 的规范里 `ChatCompletionToolMessageParam`
 * 的 `content` 是 `string | Array<...ContentPartText>`）。所以工具结果里的图片/文件在这里被
 * 提到紧接着的一条 user 消息上，文字里标注它属于哪一次调用 —— 这个投影是确定的，每次请求现算，
 * 不写回消息。
 */

import type OpenAI from "openai";
import type { ChatCompletionChunk } from "openai/resources/chat/completions";

import {
  AgentError,
  AgentNS,
  Model,
  type ChatParams,
  type ChatRequest,
  type ModelDeclaration,
  type ModelEvent,
  type ReasoningLevel,
} from "@ai-zen/agents-core";

import { formatContent, formatContentSection } from "./formatContent.js";
import { checkTools } from "./tools.js";

/** 一族实例化需要的那几样：身份、发给端点的模型名、事实、运输层 */
export interface ChatCompletionsModelOptions {
  /** 配置里那把钥匙（`config.models[].id`） */
  id: string;
  /** 发给端点的模型名（`modelName`） */
  wireName: string;
  declaration: ModelDeclaration;
  /** 已经按端点配好的 OpenAI 兼容客户端（地址、鉴权、附加头都在它身上） */
  client: OpenAI;
}

export abstract class ChatCompletionsModel extends Model {
  readonly id: string;
  readonly declaration: ModelDeclaration;
  protected readonly wireName: string;
  protected readonly client: OpenAI;

  constructor(options: ChatCompletionsModelOptions) {
    super();
    this.id = options.id;
    this.wireName = options.wireName;
    this.declaration = options.declaration;
    this.client = options.client;
  }

  protected formatBody(request: ChatRequest): unknown {
    return {
      model: this.wireName,
      ...this.formatParams(request.params),
      messages: this.formatMessages(request.messages),
      tools: this.formatTools(request.tools),
      stream: true,
      // 流式响应的最后一个 chunk 才带用量；不带这一格，整个会话的 token 就无处记
      stream_options: { include_usage: true },
    };
  }

  protected async post(body: unknown, signal?: AbortSignal): Promise<AsyncIterable<unknown>> {
    try {
      // `create()` resolve 的那一刻就是「响应头到了、流已建立」：SDK 这个 promise 要等到服务端
      // 受理之后才兑现
      return (await this.client.chat.completions.create(body as never, {
        signal,
      })) as unknown as AsyncIterable<unknown>;
    } catch (error) {
      throw this.formatError(error, "request-failed");
    }
  }

  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<ModelEvent> {
    for await (const raw of stream) {
      const chunk = raw as ChatCompletionChunk;

      if (chunk.usage) yield { kind: "usage", usage: this.formatUsage(chunk.usage) };

      const choice = chunk.choices?.[0];

      if (choice?.finish_reason) {
        yield { kind: "finish", reason: this.formatFinishReason(choice.finish_reason) };
      }

      const delta = choice?.delta as
        | {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning_details?: AgentNS.ReasoningReceipt[] | null;
            tool_calls?: {
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }[];
          }
        | undefined;

      if (!delta) continue;

      if (typeof delta.reasoning_content == "string" && delta.reasoning_content !== "") {
        yield { kind: "reasoning", text: delta.reasoning_content };
      }

      if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length > 0) {
        yield { kind: "reasoning", receipts: delta.reasoning_details };
      }

      if (typeof delta.content == "string" && delta.content !== "") {
        yield { kind: "text", text: delta.content };
      }

      if (
        delta.content !== undefined &&
        delta.content !== null &&
        typeof delta.content != "string"
      ) {
        // 这一面的正文永远是字符串。段数组属于别的面，静默丢掉等于把模型说的话吞了
        throw new AgentError(
          "stream-failed",
          `chat-completions 的增量正文不是字符串（${typeof delta.content}）`,
        );
      }

      for (const call of delta.tool_calls ?? []) {
        yield {
          kind: "toolCall",
          index: call.index ?? 0,
          ...(call.id === undefined ? {} : { id: call.id }),
          ...(call.function?.name === undefined ? {} : { name: call.function.name }),
          ...(call.function?.arguments === undefined ? {} : { arguments: call.function.arguments }),
        };
      }
    }
  }

  /** 中性参数 → 这一面的参数。方言在这里改键名与档位写法 */
  protected formatParams(params: ChatParams): Record<string, unknown> {
    const formatted = formatChatCompletionsParams(params);

    // 档位那一段要过方言：同一个档位在各家的写法不同
    if (params.reasoningLevel !== undefined) {
      delete formatted.reasoning_effort;
      Object.assign(formatted, this.formatReasoningLevel(params.reasoningLevel));
    }

    return formatted;
  }

  /** 一个档位 → 这一面的写法。缺省就是一个 `reasoning_effort`；方言在这里加开关或换键 */
  protected formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    return { reasoning_effort: level };
  }

  /**
   * 中性消息 → 这一面的消息。
   *
   * 三件事都只在这里做：白名单重排（`formatContent` 剥掉认不出的键）、推理的两半（明文走
   * `reasoning_content`，凭证走 `reasoning_details`，且只回传本模型自己产出的）、工具结果里的
   * 媒体提到下一条 user 消息。
   */
  protected formatMessages(messages: readonly AgentNS.Message[]): unknown[] {
    const formatted: unknown[] = [];

    for (const message of messages) {
      const content = message.content === undefined ? undefined : formatContent(message.content);

      if (message.role === AgentNS.Role.Tool && Array.isArray(content)) {
        formatted.push(...this.formatToolResult(message, content));
        continue;
      }

      formatted.push({
        role: message.role,
        content,
        function_call: message.function_call ?? undefined,
        tool_calls: message.tool_calls?.length ? message.tool_calls : undefined,
        tool_call_id: message.tool_call_id ?? undefined,
        reasoning_content: message.reasoning?.text ?? undefined,
        reasoning_details: this.receiptsForWire(message),
      });
    }

    return formatted;
  }

  /**
   * 一条工具结果：文字留在 `tool` 消息里，媒体挂到下一条 `user` 消息上。
   *
   * 这一面的工具消息只收文本段，图片写在里面有的服务方直接回 400（实测智谱的无视觉模型、
   * 以及最初那批 422 的后端）。挂到 user 消息上是三族里唯一到处都通的摆法，所以它在这一面是
   * 定规，不是退路。
   */
  protected formatToolResult(
    message: AgentNS.Message,
    content: AgentNS.MessageContentSection[],
  ): unknown[] {
    const texts = content
      .filter((section): section is AgentNS.TextContentSection => section.type === "text")
      .map((section) => section.text);
    const media = content.filter((section) => section.type !== "text");

    const toolMessage = {
      role: AgentNS.Role.Tool,
      // 一句都没有时给空串：编一句话会让模型以为工具说了它没说的话
      content: texts.join("\n"),
      tool_call_id: message.tool_call_id ?? undefined,
    };

    if (media.length === 0) return [toolMessage];

    return [
      toolMessage,
      {
        role: AgentNS.Role.User,
        content: [
          { type: "text", text: `[${message.tool_call_id ?? "工具"} 的输出]` },
          ...media.map((section) => formatContentSection(section)),
        ],
      },
    ];
  }

  /** 中性工具声明 → 这一面的工具声明 */
  protected formatTools(tools: readonly AgentNS.ToolDefine[]): unknown {
    if (tools.length === 0) return undefined;
    checkTools(tools);

    return tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
        // 注入 strict: true，模型按 JSON Schema 生成参数
        strict: true,
      },
    }));
  }

  /**
   * 一条 assistant 消息的推理凭证里，哪些能原样回传给这次要请求的模型。
   *
   * 凭证绑着产出方，交给别的模型直接被拒（服务方的原话是
   * `Responses continuation requires its original connection and model`）；一段会话换过模型之后，
   * 历史里必然躺着上一个模型留下的凭证。消息上没有 `modelId`（装凭证之前的消息）就无从归属，不回传。
   */
  protected receiptsForWire(message: AgentNS.Message): AgentNS.ReasoningReceipt[] | undefined {
    const receipts = message.reasoning?.receipts;
    if (receipts === undefined || receipts.length === 0) return undefined;
    if (message.modelId !== this.id) return undefined;
    return receipts;
  }

  /** 厂商的用量 → 内核的用量。细分的三项各家名字与有无都不一样，缺着就缺着 */
  protected formatUsage(usage: ChatCompletionChunk["usage"]): AgentNS.Usage {
    const wire = usage as unknown as {
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
      completion_tokens_details?: { reasoning_tokens?: number } | null;
    };

    const formatted: AgentNS.Usage = {
      prompt_tokens: wire.prompt_tokens,
      completion_tokens: wire.completion_tokens,
      total_tokens: wire.total_tokens,
    };

    const cached = wire.prompt_tokens_details?.cached_tokens;
    if (cached !== undefined) formatted.cached_tokens = cached;

    const cacheWrite = wire.prompt_tokens_details?.cache_write_tokens;
    if (cacheWrite !== undefined) formatted.cache_write_tokens = cacheWrite;

    const reasoning = wire.completion_tokens_details?.reasoning_tokens;
    if (reasoning !== undefined) formatted.reasoning_tokens = reasoning;

    return formatted;
  }

  /**
   * 厂商的结束原因 → 内核的六值枚举。
   *
   * 认不出的值直接报错：硬转成一个枚举里不存在的值，会让「为什么停下」这件事在消息上变成假话，
   * 而且是那种只在下游某一处悄悄发作的假话（例如 `pause_turn` 被当成 `stop`，工具轮次就断了）。
   */
  protected formatFinishReason(reason: string): AgentNS.FinishReason {
    switch (reason) {
      case "stop":
        return AgentNS.FinishReason.Stop;
      case "length":
        return AgentNS.FinishReason.Length;
      case "content_filter":
        return AgentNS.FinishReason.ContentFilter;
      case "function_call":
        return AgentNS.FinishReason.FunctionCall;
      case "tool_calls":
        return AgentNS.FinishReason.ToolCalls;
      default:
        throw new AgentError("stream-failed", `不认识的结束原因 "${reason}"`);
    }
  }

  /** 这一面的错误信封：`{ error: { message } }`，SDK 也会把状态码挂在 `status` 上 */
  protected formatError(error: unknown, code: "request-failed"): AgentError {
    if (error instanceof AgentError) return error;

    const wire = error as { status?: number; message?: string; error?: { message?: string } };
    const message = wire?.error?.message ?? wire?.message ?? String(error);
    const status = typeof wire?.status == "number" ? `HTTP ${wire.status}: ` : "";

    return new AgentError(code, `${status}${message}`, { cause: error });
  }
}

/**
 * 中性参数 → chat 面的参数（纯函数）。
 *
 * 抽出来是为了让不走流的那条路（会话起名、交接摘要这类辅助小请求）跟族用同一张表：
 * 两份翻译迟早会漂，而漂的那一次只会表现为「辅助请求的档位没生效」，很久没人发现。
 *
 * 档位只给缺省的写法（`reasoning_effort`）。要加开关或换键的方言在 `formatParams` 里覆盖。
 */
export function formatChatCompletionsParams(
  params: ChatParams | undefined,
): Record<string, unknown> {
  const formatted: Record<string, unknown> = {};
  if (params === undefined) return formatted;

  if (params.maxOutputTokens !== undefined) formatted.max_tokens = params.maxOutputTokens;
  if (params.reasoningLevel !== undefined) formatted.reasoning_effort = params.reasoningLevel;
  if (params.temperature !== undefined) formatted.temperature = params.temperature;
  if (params.stop !== undefined) formatted.stop = params.stop;

  return formatted;
}
