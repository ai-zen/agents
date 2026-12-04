/**
 * Responses 这一族（OpenAI 的 `/responses`）。
 *
 * 与 chat-completions 的区别不是名字，是骨架：
 * - 输入是 `input` 里的条目序列（消息、函数调用、函数结果都是平级的条目），不是 `messages` 数组；
 * - 工具结果（`function_call_output`）可以直接内联图片与文件 —— 这是这一族值得走的原因：chat 面
 *   的工具消息只收文本段，`ViewImageTool` 那种「工具结果里带图」的用法在那一面要靠提到 user
 *   消息来绕；
 * - 思考以 `reasoning` 条目回传，凭证是它的 `encrypted_content`；
 * - 用量是 `input_tokens` / `output_tokens`，和在 `response.completed` 里一次给。
 *
 * 这一族一律 `store: false`：每次请求重发完整历史、状态只在本仓的消息里，服务端不存。代价是
 * 每条 assistant 消息都要带上那串凭证（实测一条 ~2.7 KB），换来的是「会话可以搬到任何一台机器、
 * 也可以在任意时刻重放」。
 */

import type OpenAI from "openai";
import type { ResponseStreamEvent } from "openai/resources/responses/responses";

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

import { checkTools } from "./tools.js";

export interface ResponsesModelOptions {
  id: string;
  wireName: string;
  declaration: ModelDeclaration;
  client: OpenAI;
}

export abstract class ResponsesModel extends Model {
  readonly id: string;
  readonly declaration: ModelDeclaration;
  protected readonly wireName: string;
  protected readonly client: OpenAI;

  constructor(options: ResponsesModelOptions) {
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
      input: this.formatMessages(request.messages),
      tools: this.formatTools(request.tools),
      stream: true,
      // 每次都重发完整历史：服务端不留状态，凭证随消息来回。
      //
      // 因此这一族从不发 `previous_response_id` —— 那一格的含义是「上一次响应在服务端存着，
      // 接着它跑」，与「每次从自己手里的历史重算」是两条互斥的路。会话可以搬到任何一台机器、
      // 也可以在任意时刻重放，代价是每条 assistant 消息带着那串凭证。
      store: false,
      include: ["reasoning.encrypted_content"],
    };
  }

  protected async post(body: unknown, signal?: AbortSignal): Promise<AsyncIterable<unknown>> {
    try {
      return (await this.client.responses.create(body as never, {
        signal,
      })) as unknown as AsyncIterable<unknown>;
    } catch (error) {
      throw this.formatError(error, "request-failed");
    }
  }

  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<ModelEvent> {
    for await (const raw of stream) {
      const event = raw as ResponseStreamEvent;

      switch (event.type) {
        case "response.output_item.added": {
          const item = event.item as { type: string; call_id?: string; name?: string };
          if (item.type === "function_call") {
            // 名字与 `call_id` 只在这里出现一次；参数随后是流式的
            yield {
              kind: "toolCall",
              index: event.output_index,
              ...(item.call_id === undefined ? {} : { id: item.call_id }),
              ...(item.name === undefined ? {} : { name: item.name }),
            };
          }
          break;
        }

        case "response.function_call_arguments.delta":
          yield { kind: "toolCall", index: event.output_index, arguments: event.delta };
          break;

        case "response.output_text.delta":
          yield { kind: "text", text: event.delta };
          break;

        case "response.reasoning_text.delta":
        case "response.reasoning_summary_text.delta":
          yield { kind: "reasoning", text: event.delta };
          break;

        case "response.output_item.done": {
          const item = event.item as { type: string; encrypted_content?: string | null };
          // 凭证只认 `done` 那一份：`added` 时它还在长（实测 2124 → 2936 字节）
          if (item.type === "reasoning" && item.encrypted_content) {
            yield {
              kind: "reasoning",
              receipts: [event.item as unknown as AgentNS.ReasoningReceipt],
            };
          }
          break;
        }

        case "response.completed":
        case "response.incomplete": {
          const response = event.response;
          if (response?.usage) yield { kind: "usage", usage: this.formatUsage(response.usage) };
          yield { kind: "finish", reason: this.formatFinishReason(response) };
          break;
        }

        case "response.failed": {
          const message = event.response?.error?.message ?? "响应失败（服务方没给原因）";
          throw new AgentError("stream-failed", message);
        }

        default:
          // 其余事件（内容分段的增删、工具搜索、音频……）本仓不用，跳过不算丢东西：
          // 它们说的是"这一段的边界"，而正文已经从 delta 里拿全了
          break;
      }
    }
  }

  /** 中性参数 → 这一面的参数 */
  protected formatParams(params: ChatParams): Record<string, unknown> {
    const formatted: Record<string, unknown> = {};

    if (params.maxOutputTokens !== undefined) formatted.max_output_tokens = params.maxOutputTokens;

    if (params.reasoningLevel !== undefined) {
      Object.assign(formatted, this.formatReasoningLevel(params.reasoningLevel));
    }

    if (params.temperature !== undefined) formatted.temperature = params.temperature;
    if (params.stop !== undefined) formatted.stop = params.stop;

    return formatted;
  }

  protected formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    return { reasoning: { effort: level } };
  }

  /**
   * 中性消息 → `input` 条目。
   *
   * 一条中性消息可能铺成多个条目（assistant 的凭证条目 + 正文条目 + 每个工具调用一条），这是
   * 这一族与 chat 面在形状上最大的不同。
   */
  protected formatMessages(messages: readonly AgentNS.Message[]): unknown[] {
    const items: unknown[] = [];

    for (const message of messages) {
      switch (message.role) {
        case AgentNS.Role.System:
          items.push({ role: "system", content: this.formatContent(message) });
          break;

        case AgentNS.Role.User:
          items.push({ role: "user", content: this.formatContent(message) });
          break;

        case AgentNS.Role.Assistant: {
          // 凭证原样进（只回传本模型产出的那些）
          if (message.modelId === this.id) {
            items.push(...(message.reasoning?.receipts ?? []));
          }

          const text = this.plainText(message);
          if (text !== undefined) items.push({ role: "assistant", content: text });

          for (const call of message.tool_calls ?? []) {
            if (!call.function) continue;
            items.push({
              type: "function_call",
              call_id: call.id,
              name: call.function.name,
              arguments: call.function.arguments ?? "",
            });
          }
          break;
        }

        case AgentNS.Role.Tool: {
          // 工具结果可以内联媒体：这一面不搬，原样落在这里
          items.push({
            type: "function_call_output",
            call_id: message.tool_call_id,
            output: this.formatContent(message),
          });
          break;
        }

        case AgentNS.Role.Function: {
          // 老的 `function` 角色（已废弃的调用形状）：这一族没有对应条目，只能把它当工具结果
          if (message.function_call === undefined) break;
          items.push({
            type: "function_call_output",
            call_id: message.name ?? message.function_call.name ?? "function",
            output: this.formatContent(message),
          });
          break;
        }
      }
    }

    return items;
  }

  /** 一条消息的内容按这一面的段名重写；字符串原样 */
  protected formatContent(message: AgentNS.Message): unknown {
    const content = message.content;
    if (content === undefined) return "";
    if (typeof content === "string") return content;

    return content.map((section) => {
      if (section.type === "text") return { type: "input_text", text: section.text };
      if (section.type === "image_url") {
        return { type: "input_image", image_url: section.image_url.url };
      }
      return {
        type: "input_file",
        ...(section.file_id === undefined ? {} : { file_id: section.file_id }),
        ...(section.file_data === undefined ? {} : { file_data: section.file_data }),
        ...(section.filename === undefined ? {} : { filename: section.filename }),
      };
    });
  }

  /** 一条消息的纯文字部分（这一面的 assistant 正文只有一个字符串位） */
  protected plainText(message: AgentNS.Message): string | undefined {
    const content = message.content;
    if (typeof content === "string") return content === "" ? undefined : content;
    if (content === undefined) return undefined;

    const text = content
      .filter((section): section is AgentNS.TextContentSection => section.type === "text")
      .map((section) => section.text)
      .join("\n");

    return text === "" ? undefined : text;
  }

  protected formatTools(tools: readonly AgentNS.ToolDefine[]): unknown {
    if (tools.length === 0) return undefined;
    // 这一族也走同一道门：freeform 工具在这里同样没有定义形状
    checkTools(tools);

    return tools.map((tool) => ({
      type: "function",
      name: tool.function.name,
      description: tool.function.description,
      parameters: tool.function.parameters,
      strict: true,
    }));
  }

  /** 这一面的用量：合计三项换个名字，细分的两项也在不同的位置 */
  protected formatUsage(usage: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
    output_tokens_details?: { reasoning_tokens?: number } | null;
  }): AgentNS.Usage {
    const formatted: AgentNS.Usage = {
      prompt_tokens: usage.input_tokens ?? 0,
      completion_tokens: usage.output_tokens ?? 0,
      total_tokens: usage.total_tokens ?? 0,
    };

    const cached = usage.input_tokens_details?.cached_tokens;
    if (cached !== undefined) formatted.cached_tokens = cached;

    const cacheWrite = usage.input_tokens_details?.cache_write_tokens;
    if (cacheWrite !== undefined) formatted.cache_write_tokens = cacheWrite;

    const reasoning = usage.output_tokens_details?.reasoning_tokens;
    if (reasoning !== undefined) formatted.reasoning_tokens = reasoning;

    return formatted;
  }

  /** 这一族的结束原因在 `response.status` 与 `incomplete_details.reason` 上；认不出就报错 */
  protected formatFinishReason(response: {
    status?: string;
    incomplete_details?: { reason?: string } | null;
  }): AgentNS.FinishReason {
    if (response.status === "completed") return AgentNS.FinishReason.Stop;

    if (response.status === "incomplete") {
      switch (response.incomplete_details?.reason) {
        case "max_output_tokens":
          return AgentNS.FinishReason.Length;
        case "content_filter":
          return AgentNS.FinishReason.ContentFilter;
        default:
          throw new AgentError(
            "stream-failed",
            `不认识的未完成原因 "${response.incomplete_details?.reason ?? "未给"}"`,
          );
      }
    }

    throw new AgentError("stream-failed", `不认识的响应状态 "${response.status ?? "未给"}"`);
  }

  protected formatError(error: unknown, code: "request-failed"): AgentError {
    if (error instanceof AgentError) return error;

    const wire = error as { status?: number; message?: string; error?: { message?: string } };
    const message = wire?.error?.message ?? wire?.message ?? String(error);
    const status = typeof wire?.status == "number" ? `HTTP ${wire.status}: ` : "";

    return new AgentError(code, `${status}${message}`, { cause: error });
  }
}
