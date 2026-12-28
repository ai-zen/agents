import {
  AgentError,
  AgentNS,
  type ChatParams,
  type ChatRequest,
  type ReasoningLevel,
} from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import { EndpointModel } from "./EndpointModel.js";

const ANTHROPIC_VERSION = "2023-06-01";

const DEFAULT_MAX_OUTPUT_TOKENS = 4096;

interface WireEvent {
  type?: string;

  index?: number;
  message?: { usage?: WireUsage };
  content_block?: { type?: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    partial_json?: string;
    signature?: string;
    stop_reason?: string;
  };
  usage?: WireUsage;
  error?: { message?: string };
}

interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  output_tokens_details?: { thinking_tokens?: number };
}

interface BlockState {
  readonly type: string;
  thinking: string;
  signature: string;
}

export class MessagesModel extends EndpointModel {
  protected readonly facePath = "/messages";

  readonly systemMessages = "hoisted-to-top";

  protected override wireHeaders(): Record<string, string> {
    const headers = super.wireHeaders();
    if (headers["authorization"] === `Bearer ${this.apiKey}`) delete headers["authorization"];
    if (headers["x-api-key"] === undefined) headers["x-api-key"] = this.apiKey;
    if (headers["anthropic-version"] === undefined)
      headers["anthropic-version"] = ANTHROPIC_VERSION;
    return headers;
  }

  protected async formatBody(request: ChatRequest, stream = true): Promise<unknown> {
    const { system, messages } = await this.formatMessages(request.messages);
    return {
      ...this.formatParams(request.params),

      model: this.wireName,
      ...(system === undefined ? {} : { system }),
      messages,
      ...(request.tools.length === 0 ? {} : { tools: this.formatTools(request.tools) }),

      ...(stream ? { stream: true } : {}),
    };
  }

  protected textOfComplete(payload: unknown): string {
    const content = (payload as { content?: unknown } | null)?.content;
    if (!Array.isArray(content)) return "";
    let text = "";
    for (const part of content) {
      const section = part as { type?: unknown; text?: unknown };
      if (section.type === "text" && typeof section.text === "string") text += section.text;
    }
    return text;
  }

  protected formatParams(params: ChatParams | undefined): Record<string, unknown> {
    const wire: Record<string, unknown> = {
      max_tokens:
        params?.maxOutputTokens ?? this.declaration.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    };
    if (params === undefined) return wire;
    if (params.reasoningLevel !== undefined) {
      Object.assign(wire, this.formatReasoningLevel(params.reasoningLevel));
    }
    if (params.temperature !== undefined) wire.temperature = params.temperature;
    if (params.stop !== undefined) wire.stop_sequences = params.stop;
    return wire;
  }

  protected formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    if (level === "off") return { thinking: { type: "disabled" } };
    return { output_config: { effort: level } };
  }

  protected async formatMessages(messages: readonly AgentNS.Message[]): Promise<{
    system?: string;
    messages: unknown[];
  }> {
    const system: string[] = [];
    const formatted: { role: "user" | "assistant"; content: unknown }[] = [];

    for (const message of messages) {
      switch (message.role) {
        case AgentNS.Role.System: {
          const text = plainTextOf(message);
          if (text !== undefined) system.push(text);
          break;
        }

        case AgentNS.Role.Tool:
        case AgentNS.Role.Function: {
          const failed =
            message.status === AgentNS.MessageStatus.Aborted ||
            message.status === AgentNS.MessageStatus.Error;
          const block = {
            type: "tool_result",
            tool_use_id: message.tool_call_id ?? message.name ?? "function",
            content: await this.formatContent(message),
            ...(failed ? { is_error: true } : {}),
          };
          const last = formatted.at(-1);

          if (
            last?.role === "user" &&
            Array.isArray(last.content) &&
            (last.content.at(-1) as { type?: string } | undefined)?.type === "tool_result"
          ) {
            last.content.push(block);
          } else {
            formatted.push({ role: "user", content: [block] });
          }
          break;
        }

        case AgentNS.Role.Assistant: {
          const content: unknown[] = [];

          if (message.modelId === this.id) content.push(...(message.reasoning?.receipts ?? []));

          const text = plainTextOf(message);
          if (text !== undefined) content.push({ type: "text", text });

          for (const call of message.tool_calls ?? []) {
            if (call.function === undefined) continue;
            content.push({
              type: "tool_use",
              id: call.id ?? "",
              name: call.function.name ?? "",

              input: parseArguments(call.function.arguments),
            });
          }

          if (content.length > 0) formatted.push({ role: "assistant", content });
          break;
        }

        default: {
          formatted.push({ role: "user", content: await this.formatContent(message) });
          break;
        }
      }
    }

    if (formatted[0]?.role === "assistant") {
      formatted.unshift({ role: "user", content: [{ type: "text", text: "" }] });
    }

    return {
      ...(system.length === 0 ? {} : { system: system.join("\n\n") }),
      messages: formatted,
    };
  }

  protected async formatContent(message: AgentNS.Message): Promise<unknown> {
    const content = message.content;
    if (content === undefined) return "";
    if (typeof content === "string") return content;
    return Promise.all(content.map((section) => this.wireSection(section)));
  }

  private async wireSection(
    section: AgentNS.MessageContentSection,
  ): Promise<Record<string, unknown>> {
    if (section.type === "text") return { type: "text", text: section.text };
    if (section.type === "image_url") {
      const source = imageSource(section.image_url.url);

      return source === undefined
        ? { type: "text", text: `[image: ${section.image_url.url.slice(0, 80)}]` }
        : { type: "image", source };
    }
    if (section.type === "image") return await this.wireAssetImage(section);
    return this.wireFile(section);
  }

  private async wireAssetImage(block: AgentNS.AssetImageSection): Promise<Record<string, unknown>> {
    const content = await this.assets?.contentOf(block.assetId);
    if (content === undefined) {
      throw new AgentError(
        "asset-unsupported",
        this.t("无法发送图片「{assetId}」：该图片的字节未加载", { assetId: block.assetId }),
      );
    }
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: block.mimeType ?? content.mimeType,
        data: Buffer.from(content.bytes).toString("base64"),
      },
    };
  }

  private wireFile(section: AgentNS.FileContentSection): Record<string, unknown> {
    if (section.file_data !== undefined) {
      const parsed = parseDataUrl(section.file_data);
      if (parsed !== undefined) {
        return {
          type: "document",
          source: { type: "base64", media_type: parsed.mediaType, data: parsed.data },
          ...(section.filename === undefined ? {} : { title: section.filename }),
        };
      }
    }
    const named = section.file_id ?? section.filename ?? "unnamed";
    return { type: "text", text: `[file ${named}]` };
  }

  private formatTools(tools: readonly AgentNS.ToolDefine[]): unknown[] {
    return tools.map((tool) => ({
      name: tool.function.name,
      description: tool.function.description,
      input_schema: tool.function.parameters,
    }));
  }

  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta> {
    const blocks = new Map<number, BlockState>();
    const slots = new Map<number, number>();
    const usage: WireUsage = {};

    for await (const raw of stream) {
      const data = (raw as { readonly data?: unknown }).data;
      if (typeof data !== "string") continue;
      if (data === "[DONE]") return;
      const event = readEvent(data, this.t);

      switch (event.type) {
        case "message_start": {
          mergeUsage(usage, event.message?.usage);
          const snapshot = usageOf(usage);
          if (snapshot !== undefined) yield { usage: snapshot };
          break;
        }

        case "content_block_start": {
          const index = event.index ?? 0;
          const type = event.content_block?.type ?? "text";
          blocks.set(index, { type, thinking: "", signature: "" });
          if (type !== "tool_use") break;

          yield {
            tool_calls: [
              {
                type: "function",
                index: slotOf(slots, index),
                ...(event.content_block?.id === undefined ? {} : { id: event.content_block.id }),
                ...(event.content_block?.name === undefined
                  ? {}
                  : { function: { name: event.content_block.name } }),
              },
            ],
          };
          break;
        }

        case "content_block_delta": {
          const index = event.index ?? 0;
          const block = blocks.get(index);
          if (block === undefined) break;
          const delta = event.delta;

          if (delta?.type === "text_delta" && delta.text !== undefined && delta.text !== "") {
            yield { content: delta.text };
            break;
          }

          if (
            delta?.type === "thinking_delta" &&
            delta.thinking !== undefined &&
            delta.thinking !== ""
          ) {
            block.thinking += delta.thinking;
            yield { reasoning: { text: delta.thinking } };
            break;
          }

          if (delta?.type === "signature_delta" && delta.signature !== undefined) {
            block.signature += delta.signature;
            break;
          }

          if (
            delta?.type === "input_json_delta" &&
            delta.partial_json !== undefined &&
            delta.partial_json !== ""
          ) {
            yield {
              tool_calls: [
                {
                  type: "function",
                  index: slotOf(slots, index),
                  function: { arguments: delta.partial_json },
                },
              ],
            };
          }
          break;
        }

        case "content_block_stop": {
          const block = blocks.get(event.index ?? 0);

          if (block?.type === "thinking" && block.signature !== "") {
            yield {
              reasoning: {
                receipts: [
                  { type: "thinking", thinking: block.thinking, signature: block.signature },
                ],
              },
            };
          }
          break;
        }

        case "message_delta": {
          mergeUsage(usage, event.usage);
          const delta: AgentNS.Delta = {};
          const snapshot = usageOf(usage);
          if (snapshot !== undefined) delta.usage = snapshot;
          const stopReason = event.delta?.stop_reason;
          if (stopReason !== undefined && stopReason !== "") {
            delta.finish_reason = finishReasonOf(stopReason, this.t);
          }
          if (Object.keys(delta).length > 0) yield delta;
          break;
        }

        case "error": {
          const message = event.error?.message ?? this.t("服务方未提供原因");
          throw new AgentError("stream-failed", this.t("流返回错误：{message}", { message }));
        }

        default:
          break;
      }
    }
  }
}

function readEvent(payload: string, t: Translator): WireEvent {
  try {
    return JSON.parse(payload) as WireEvent;
  } catch (cause) {
    throw new AgentError(
      "stream-failed",
      t("无法解析流中的分片：{why}", { why: describe(cause) }),
      {
        cause,
      },
    );
  }
}

function mergeUsage(target: WireUsage, source: WireUsage | undefined): void {
  if (source === undefined) return;
  if (source.input_tokens !== undefined) target.input_tokens = source.input_tokens;
  if (source.output_tokens !== undefined) target.output_tokens = source.output_tokens;
  if (source.cache_read_input_tokens !== undefined) {
    target.cache_read_input_tokens = source.cache_read_input_tokens;
  }
  if (source.cache_creation_input_tokens !== undefined) {
    target.cache_creation_input_tokens = source.cache_creation_input_tokens;
  }
  if (source.cache_creation !== undefined) target.cache_creation = source.cache_creation;
  if (source.output_tokens_details !== undefined) {
    target.output_tokens_details = source.output_tokens_details;
  }
}

function usageOf(usage: WireUsage): AgentNS.Usage | undefined {
  const prompt = usage.input_tokens;
  const completion = usage.output_tokens;
  if (prompt === undefined && completion === undefined) return undefined;

  const formatted: AgentNS.Usage = {
    prompt_tokens: prompt ?? 0,
    completion_tokens: completion ?? 0,
    total_tokens: (prompt ?? 0) + (completion ?? 0),
  };

  if (usage.cache_read_input_tokens !== undefined) {
    formatted.cached_tokens = usage.cache_read_input_tokens;
  }

  const write =
    (usage.cache_creation_input_tokens ?? 0) ||
    (usage.cache_creation?.ephemeral_5m_input_tokens ?? 0) +
      (usage.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  if (write > 0) formatted.cache_write_tokens = write;

  const thinking = usage.output_tokens_details?.thinking_tokens;
  if (thinking !== undefined && thinking > 0) formatted.reasoning_tokens = thinking;

  return formatted;
}

function slotOf(slots: Map<number, number>, index: number): number {
  const known = slots.get(index);
  if (known !== undefined) return known;
  const slot = slots.size;
  slots.set(index, slot);
  return slot;
}

function finishReasonOf(reason: string, t: Translator): AgentNS.FinishReason {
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
      throw new AgentError("stream-failed", t("无法识别 stop_reason「{reason}」", { reason }));
  }
}

function plainTextOf(message: AgentNS.Message): string | undefined {
  const content = message.content;
  if (typeof content === "string") return content === "" ? undefined : content;
  if (content === undefined) return undefined;

  let text = "";
  for (const section of content) {
    if (section.type !== "text") continue;
    text += text === "" ? section.text : `\n${section.text}`;
  }
  return text === "" ? undefined : text;
}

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

function parseArguments(argumentsText: string | undefined): Record<string, unknown> {
  if (argumentsText === undefined || argumentsText === "") return {};
  try {
    const parsed: unknown = JSON.parse(argumentsText);
    if (typeof parsed !== "object" || parsed === null) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}
