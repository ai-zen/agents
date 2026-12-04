/**
 * messages 这一族（Anthropic 的形状）。
 *
 * 与另两族的骨架差异：
 * - 输入只有 user / assistant 两种角色，system 是请求体上的一个字符串；工具结果不是「一种角色」，
 *   而是塞在 **user 消息里**的 `tool_result` 块；
 * - 思考是内容块（`thinking`），它可以带一个 `signature` —— 这个签名必须原样回传，否则服务方拒绝
 *   续跑。所以凭证在这里是「整块 thinking（含正文与签名）」，而不是一串独立字节；
 * - 用量分两处：`message_start` 给输入，`message_delta` 给输出；缓存细分在
 *   `cache_read_input_tokens` / `cache_creation_input_tokens` 上；
 * - 结束原因叫 `stop_reason`（`end_turn` / `max_tokens` / `tool_use` / `refusal`…）。
 *
 * 这一族不发 `previous_response_id` 那一类服务端状态，也不发任何「服务端工具」：每次请求都从自己
 * 手里的历史重算。
 */

import type OpenAI from "openai";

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

export interface MessagesModelOptions {
  id: string;
  wireName: string;
  declaration: ModelDeclaration;
  /**
   * 这一族的请求不走 OpenAI SDK 的 chat 面，但客户端身上那些东西（地址、鉴权、附加头）还要用：
   * SDK 的 `create` 只认自家路径，所以这里直接用它带的 `fetch`。
   */
  client: OpenAI;
  /**
   * 端点的附加头（会话标识、User-Agent）。
   *
   * 不能从客户端身上反查：`openai` 7 的客户端不暴露 `defaultHeaders`。装配方两边给同一份 ——
   * 客户端用它们，这一族发请求时也带上（少了 `x-opencode-session`，网关直接回 MissingSessionID）。
   */
  headers?: Record<string, string>;
}

export abstract class MessagesModel extends Model {
  readonly id: string;
  readonly declaration: ModelDeclaration;
  protected readonly wireName: string;
  protected readonly client: OpenAI;
  protected readonly extraHeaders: Record<string, string>;

  constructor(options: MessagesModelOptions) {
    super();
    this.id = options.id;
    this.wireName = options.wireName;
    this.declaration = options.declaration;
    this.client = options.client;
    this.extraHeaders = options.headers ?? {};
  }

  protected formatBody(request: ChatRequest): unknown {
    const { system, messages } = this.formatMessages(request.messages);

    return {
      model: this.wireName,
      max_tokens: request.params.maxOutputTokens ?? this.declaration.maxOutputTokens ?? 4096,
      ...(system === undefined ? {} : { system }),
      messages,
      tools: this.formatTools(request.tools),
      stream: true,
      ...this.formatReasoning(request.params.reasoningLevel),
    };
  }

  protected async post(body: unknown, signal?: AbortSignal): Promise<AsyncIterable<unknown>> {
    const base = this.client.baseURL.replace(/\/$/, "");
    const headers: Record<string, string> = {
      // 端点声明的那些头（会话标识、User-Agent）必须带上：网关靠它们路由
      ...this.extraHeaders,
      "content-type": "application/json",
      // 这一面的鉴权头与 chat 面不同：没有 `Authorization`，只有 `x-api-key` 与版本头
      "x-api-key": this.client.apiKey ?? "",
      "anthropic-version": "2023-06-01",
    };

    let response: Response;
    try {
      response = await fetch(`${base}/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      throw this.formatError(error, "request-failed");
    }

    if (!response.ok) throw this.formatError(await response.text(), "request-failed");

    return readSSE(response.body);
  }

  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<ModelEvent> {
    /** 每个内容块的进度：正文、参数串、思考块（含签名） */
    const blocks = new Map<
      number,
      { type: string; text: string; json: string; id?: string; name?: string }
    >();

    for await (const raw of stream) {
      const event = raw as {
        type?: string;
        index?: number;
        message?: { usage?: MessageUsage };
        content_block?: { type?: string; id?: string; name?: string };
        delta?: {
          type?: string;
          text?: string;
          thinking?: string;
          partial_json?: string;
          signature?: string;
          stop_reason?: string;
        };
        usage?: MessageUsage;
      };

      switch (event.type) {
        case "message_start": {
          const usage = event.message?.usage;
          if (usage) {
            const formatted = this.formatUsage(usage, undefined);
            if (formatted !== undefined) yield { kind: "usage", usage: formatted };
          }
          break;
        }

        case "content_block_start": {
          const type = event.content_block?.type ?? "text";
          blocks.set(event.index ?? 0, {
            type,
            text: "",
            json: "",
            ...(event.content_block?.id === undefined ? {} : { id: event.content_block.id }),
            ...(event.content_block?.name === undefined ? {} : { name: event.content_block.name }),
          });
          if (type === "tool_use") {
            yield {
              kind: "toolCall",
              index: event.index ?? 0,
              ...(event.content_block?.id === undefined ? {} : { id: event.content_block.id }),
              ...(event.content_block?.name === undefined
                ? {}
                : { name: event.content_block.name }),
            };
          }
          break;
        }

        case "content_block_delta": {
          const at = event.index ?? 0;
          const block = blocks.get(at);
          if (block === undefined) break;

          if (event.delta?.type === "text_delta" && event.delta.text) {
            block.text += event.delta.text;
            yield { kind: "text", text: event.delta.text };
          } else if (event.delta?.type === "thinking_delta" && event.delta.thinking) {
            // 明文照发（界面要显示），签名在块结束时随凭证一起交回
            block.text += event.delta.thinking;
            yield { kind: "reasoning", text: event.delta.thinking };
          } else if (event.delta?.type === "signature_delta" && event.delta.signature) {
            block.json += event.delta.signature;
          } else if (event.delta?.type === "input_json_delta" && event.delta.partial_json) {
            block.json += event.delta.partial_json;
            yield { kind: "toolCall", index: at, arguments: event.delta.partial_json };
          }
          break;
        }

        case "content_block_stop": {
          const at = event.index ?? 0;
          const block = blocks.get(at);
          // 思考块带签名时，整块作为凭证交回去：这一族要求「原文 + 签名」一起原样回传
          if (block?.type === "thinking" && block.json !== "") {
            yield {
              kind: "reasoning",
              receipts: [{ type: "thinking", thinking: block.text, signature: block.json }],
            };
          }
          break;
        }

        case "message_delta": {
          if (event.usage) {
            const formatted = this.formatUsage(event.usage, blockUsageOutput(event.usage));
            if (formatted !== undefined) yield { kind: "usage", usage: formatted };
          }
          if (event.delta?.stop_reason) {
            yield { kind: "finish", reason: this.formatFinishReason(event.delta.stop_reason) };
          }
          break;
        }

        case "error": {
          const message =
            (event as { error?: { message?: string } }).error?.message ?? "流里报了错";
          throw new AgentError("stream-failed", message);
        }

        default:
          // `ping` 与第一次加的内容块通知对内核没有信息，跳过
          break;
      }
    }
  }

  /** 一个档位 → 这一面对思考的写法。方言在这里改（网关统一用 `output_config.effort`） */
  protected formatReasoning(level: ReasoningLevel | undefined): Record<string, unknown> {
    if (level === undefined) return {};
    if (level === "off") return { thinking: { type: "disabled" } };
    return { output_config: { effort: level } };
  }

  /**
   * 中性消息 → `system` 与 `messages`。
   *
   * 三个转换点：system 提到顶层的字符串；工具结果改成 user 消息里的 `tool_result` 块（连续的几条
   * 合成一条 user 消息）；assistant 的凭证排在正文与工具调用之前（这一面要求 thinking 在块序列
   * 的最前面）。
   */
  protected formatMessages(messages: readonly AgentNS.Message[]): {
    system?: string;
    messages: unknown[];
  } {
    const system: string[] = [];
    const formatted: { role: "user" | "assistant"; content: unknown[] }[] = [];

    for (const message of messages) {
      if (message.role === AgentNS.Role.System) {
        const text = this.plainText(message);
        if (text !== undefined) system.push(text);
        continue;
      }

      if (message.role === AgentNS.Role.Tool || message.role === AgentNS.Role.Function) {
        const block = {
          type: "tool_result",
          tool_use_id: message.tool_call_id ?? message.name ?? "function",
          content: this.formatContent(message),
        };
        const last = formatted.at(-1);
        // 连续的几条工具结果合成一条 user 消息：这一面里它们是同一批内容块
        if (
          last?.role === "user" &&
          (last.content.at(-1) as { type?: string })?.type === "tool_result"
        ) {
          last.content.push(block);
        } else {
          formatted.push({ role: "user", content: [block] });
        }
        continue;
      }

      if (message.role === AgentNS.Role.Assistant) {
        const content: unknown[] = [];

        if (message.modelId === this.id) {
          content.push(...(message.reasoning?.receipts ?? []));
        }

        const text = this.plainText(message);
        if (text !== undefined) content.push({ type: "text", text });

        for (const call of message.tool_calls ?? []) {
          if (!call.function) continue;
          content.push({
            type: "tool_use",
            id: call.id,
            name: call.function.name,
            input: parseArguments(call.function.arguments),
          });
        }

        if (content.length > 0) formatted.push({ role: "assistant", content });
        continue;
      }

      formatted.push({ role: "user", content: this.formatContent(message) as unknown[] });
    }

    // 这一面要求消息以 user 开头：历史被 omit 掐掉之后可能剩下 assistant，补一条空的 user
    if (formatted[0]?.role === "assistant")
      formatted.unshift({ role: "user", content: [{ type: "text", text: "" }] });

    return {
      ...(system.length === 0 ? {} : { system: system.join("\n\n") }),
      messages: formatted,
    };
  }

  /** 一条消息的内容 → 这一面的内容块 */
  protected formatContent(message: AgentNS.Message): unknown {
    const content = message.content;
    if (content === undefined) return "";
    if (typeof content === "string") return content;

    return content.map((section) => {
      if (section.type === "text") return { type: "text", text: section.text };

      if (section.type === "image_url") {
        const source = imageSource(section.image_url.url);
        return source === undefined ? { type: "text", text: "[图片]" } : { type: "image", source };
      }

      if (section.file_data !== undefined) {
        const parsed = parseDataUrl(section.file_data);
        return parsed === undefined
          ? { type: "text", text: `[文件 ${section.filename ?? ""}]` }
          : {
              type: "document",
              source: { type: "base64", media_type: parsed.mediaType, data: parsed.data },
              ...(section.filename === undefined ? {} : { title: section.filename }),
            };
      }

      return { type: "text", text: `[文件 ${section.file_id ?? ""}]` };
    });
  }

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

    return tools.map((tool) => ({
      name: tool.function.name,
      description: tool.function.description,
      input_schema: tool.function.parameters,
    }));
  }

  /** 用量：输入在第一处、输出在第二处，所以两处各自只带自己那几格 */
  protected formatUsage(
    usage: MessageUsage,
    output: { output?: number; total?: number } | undefined,
  ): AgentNS.Usage | undefined {
    const prompt = usage.input_tokens;
    const completion = output?.output ?? usage.output_tokens;

    if (prompt === undefined && completion === undefined) return undefined;

    const formatted: AgentNS.Usage = {
      prompt_tokens: prompt ?? 0,
      completion_tokens: completion ?? 0,
      total_tokens: (prompt ?? 0) + (completion ?? 0),
    };

    const cached = usage.cache_read_input_tokens;
    if (cached !== undefined) formatted.cached_tokens = cached;

    // 这一面把「写进缓存」拆成 5 分钟与 1 小时两档；内核只留合计
    const write =
      (usage.cache_creation_input_tokens ?? 0) ||
      (usage.cache_creation?.ephemeral_5m_input_tokens ?? 0) +
        (usage.cache_creation?.ephemeral_1h_input_tokens ?? 0);
    if (write > 0) formatted.cache_write_tokens = write;

    const reasoning = usage.output_tokens_details?.thinking_tokens;
    if (reasoning !== undefined && reasoning > 0) formatted.reasoning_tokens = reasoning;

    return formatted;
  }

  /** 这一面的结束原因；认不出的当场抛（不许造一个枚举里没有的值） */
  protected formatFinishReason(reason: string): AgentNS.FinishReason {
    switch (reason) {
      case "end_turn":
      case "stop_sequence":
        return AgentNS.FinishReason.Stop;
      case "max_tokens":
        return AgentNS.FinishReason.Length;
      case "tool_use":
        return AgentNS.FinishReason.ToolCalls;
      case "refusal":
        return AgentNS.FinishReason.ContentFilter;
      default:
        throw new AgentError("stream-failed", `不认识的结束原因 "${reason}"`);
    }
  }

  protected formatError(error: unknown, code: "request-failed"): AgentError {
    if (error instanceof AgentError) return error;

    const text =
      typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
    const message = /"message"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? text.slice(0, 300);

    return new AgentError(code, message, { cause: error });
  }
}

/** 这一面的用量字段（输入与输出分散在两处，所以两处都按这个形状读） */
interface MessageUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  output_tokens_details?: { thinking_tokens?: number };
}

function blockUsageOutput(usage: MessageUsage): { output?: number; total?: number } {
  return { output: usage.output_tokens };
}

/** `data:image/png;base64,…` → 这一面的 base64 源；http(s) 地址 → url 源 */
function imageSource(url: string): Record<string, unknown> | undefined {
  if (/^https?:/i.test(url)) return { type: "url", url };

  const parsed = parseDataUrl(url);
  if (parsed === undefined) return undefined;

  return { type: "base64", media_type: parsed.mediaType, data: parsed.data };
}

function parseDataUrl(url: string): { mediaType: string; data: string } | undefined {
  const match = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/s.exec(url);
  if (match === null) return undefined;
  return { mediaType: match[1]!, data: match[2]! };
}

/** 工具参数：这一面要的是对象，不是一个 JSON 字符串 */
function parseArguments(argumentsText: string | undefined): Record<string, unknown> {
  if (argumentsText === undefined || argumentsText === "") return {};
  try {
    const parsed: unknown = JSON.parse(argumentsText);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** SSE：一行一个 `data:`，空行是事件结束（这一面的事件全在 data 里） */
async function* readSSE(body: ReadableStream<Uint8Array> | null): AsyncIterable<unknown> {
  if (body === null) return;

  const decoder = new TextDecoder();
  let buffer = "";

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "" || payload === "[DONE]") continue;
      try {
        yield JSON.parse(payload);
      } catch {
        // 非 JSON 的 data 行（心跳之类）跳过
      }
    }
  }
}
