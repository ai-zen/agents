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

interface WireEvent {
  type?: string;

  output_index?: number;
  item?: {
    type?: string;
    call_id?: string;
    name?: string;
    encrypted_content?: string | null;
  };
  delta?: string;
  response?: {
    status?: string;
    incomplete_details?: { reason?: string } | null;
    error?: { message?: string } | null;
    usage?: WireUsage;
  };
}

interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
  output_tokens_details?: { reasoning_tokens?: number } | null;
}

export class ResponsesModel extends EndpointModel {
  protected readonly facePath = "/responses";

  readonly systemMessages = "in-place";

  protected async formatBody(request: ChatRequest, stream = true): Promise<unknown> {
    return {
      model: this.wireName,
      ...this.formatParams(request.params),
      input: await this.formatMessages(request.messages),

      ...(request.tools.length === 0 ? {} : { tools: this.formatTools(request.tools) }),

      ...(stream ? { stream: true } : {}),
      store: false,
      include: ["reasoning.encrypted_content"],
    };
  }

  protected textOfComplete(payload: unknown): string {
    const response = payload as { error?: { message?: string }; output?: unknown[] } | null;

    if (response?.error !== undefined && response.error !== null) {
      throw new AgentError(
        "request-failed",
        this.t("端点报告本次调用失败：{message}", {
          message: response.error.message ?? this.t("服务方未提供原因"),
        }),
      );
    }
    const items = Array.isArray(response?.output) ? response.output : [];
    let text = "";
    for (const item of items) {
      const entry = item as { type?: unknown; content?: unknown };
      if (entry.type !== "message" || !Array.isArray(entry.content)) continue;
      for (const part of entry.content) {
        const section = part as { type?: unknown; text?: unknown };
        if (section.type === "output_text" && typeof section.text === "string") {
          text += section.text;
        }
      }
    }
    return text;
  }

  protected formatParams(params: ChatParams | undefined): Record<string, unknown> {
    const wire: Record<string, unknown> = {};
    if (params === undefined) return wire;
    if (params.maxOutputTokens !== undefined) wire.max_output_tokens = params.maxOutputTokens;
    if (params.reasoningLevel !== undefined) {
      Object.assign(wire, this.formatReasoningLevel(params.reasoningLevel));
    }
    if (params.temperature !== undefined) wire.temperature = params.temperature;
    if (params.stop !== undefined) wire.stop = params.stop;
    return wire;
  }

  protected formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    return { reasoning: { effort: level } };
  }

  protected async formatMessages(messages: readonly AgentNS.Message[]): Promise<unknown[]> {
    const items: unknown[] = [];

    for (const message of messages) {
      switch (message.role) {
        case AgentNS.Role.System:
          items.push({ role: "system", content: await this.formatContent(message) });
          break;

        case AgentNS.Role.User:
          items.push({ role: "user", content: await this.formatContent(message) });
          break;

        case AgentNS.Role.Assistant: {
          if (message.modelId === this.id) {
            items.push(...(message.reasoning?.receipts ?? []));
          }

          const text = plainText(message);
          if (text !== undefined) items.push({ role: "assistant", content: text });

          for (const call of message.tool_calls ?? []) {
            if (call.function === undefined) continue;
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
          items.push({
            type: "function_call_output",
            call_id: message.tool_call_id,
            output: await this.formatContent(message),
          });
          break;
        }

        case AgentNS.Role.Function: {
          if (message.function_call === undefined) break;
          items.push({
            type: "function_call_output",
            call_id: message.name ?? message.function_call.name ?? "function",
            output: await this.formatContent(message),
          });
          break;
        }

        default:
          break;
      }
    }

    return items;
  }

  private async formatContent(message: AgentNS.Message): Promise<unknown> {
    const content = message.content;
    if (content === undefined) return "";
    if (typeof content === "string") return content;

    return Promise.all(
      content.map(async (section) => {
        if (section.type === "text") return { type: "input_text", text: section.text };
        if (section.type === "image_url")
          return { type: "input_image", image_url: section.image_url.url };
        if (section.type === "image") return await this.wireImage(section);
        return {
          type: "input_file",
          ...(section.file_id === undefined ? {} : { file_id: section.file_id }),
          ...(section.file_data === undefined ? {} : { file_data: section.file_data }),
          ...(section.filename === undefined ? {} : { filename: section.filename }),
        };
      }),
    );
  }

  private async wireImage(block: AgentNS.AssetImageSection): Promise<Record<string, unknown>> {
    const asset = await this.wireAsset(block);
    if ("fileId" in asset) return { type: "input_file", file_id: asset.fileId };
    return { type: "input_image", image_url: asset.url };
  }

  private formatTools(tools: readonly AgentNS.ToolDefine[]): unknown[] {
    return tools.map((tool) => ({
      type: "function",
      name: tool.function.name,
      description: tool.function.description,
      parameters: tool.function.parameters,
      strict: true,
    }));
  }

  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta> {
    const slots = new Map<number, number>();
    for await (const raw of stream) {
      const data = (raw as { readonly data?: unknown }).data;
      if (typeof data !== "string") continue;
      if (data === "[DONE]") return;
      const delta = readDelta(data, slots, this.t);
      if (delta !== undefined) yield delta;
    }
  }
}

function readDelta(
  payload: string,
  slots: Map<number, number>,
  t: Translator,
): AgentNS.Delta | undefined {
  let event: WireEvent;
  try {
    event = JSON.parse(payload) as WireEvent;
  } catch (cause) {
    throw new AgentError(
      "stream-failed",
      t("无法解析流中的分片：{why}", { why: describe(cause) }),
      {
        cause,
      },
    );
  }

  switch (event.type) {
    case "response.output_item.added": {
      const item = event.item;
      if (item?.type !== "function_call") return undefined;

      return {
        tool_calls: [
          {
            type: "function",
            index: slotOf(slots, event.output_index),
            ...(item.call_id === undefined ? {} : { id: item.call_id }),
            ...(item.name === undefined ? {} : { function: { name: item.name } }),
          },
        ],
      };
    }

    case "response.function_call_arguments.delta": {
      if (event.delta === undefined || event.delta === "") return undefined;
      return {
        tool_calls: [
          {
            type: "function",
            index: slotOf(slots, event.output_index),
            function: { arguments: event.delta },
          },
        ],
      };
    }

    case "response.output_text.delta": {
      if (event.delta === undefined || event.delta === "") return undefined;
      return { content: event.delta };
    }

    case "response.reasoning_text.delta":
    case "response.reasoning_summary_text.delta": {
      if (event.delta === undefined || event.delta === "") return undefined;
      return { reasoning: { text: event.delta } };
    }

    case "response.output_item.done": {
      const item = event.item;

      if (item?.type !== "reasoning" || item.encrypted_content === null) return undefined;
      if (item.encrypted_content === undefined) return undefined;
      return { reasoning: { receipts: [item as unknown as AgentNS.ReasoningReceipt] } };
    }

    case "response.completed":
    case "response.incomplete": {
      const response = event.response;
      if (response === undefined) return undefined;
      const delta: AgentNS.Delta = { finish_reason: finishReasonOf(response, t) };
      if (response.usage !== undefined) delta.usage = usageOf(response.usage);
      return delta;
    }

    case "response.failed": {
      const message = event.response?.error?.message ?? t("服务方未提供原因");
      throw new AgentError("stream-failed", t("端点报告本次调用失败：{message}", { message }));
    }

    default:
      return undefined;
  }
}

function slotOf(slots: Map<number, number>, outputIndex: number | undefined): number {
  const key = outputIndex ?? 0;
  const known = slots.get(key);
  if (known !== undefined) return known;
  const slot = slots.size;
  slots.set(key, slot);
  return slot;
}

function usageOf(usage: WireUsage): AgentNS.Usage {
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

function finishReasonOf(
  response: {
    status?: string;
    incomplete_details?: { reason?: string } | null;
  },
  t: Translator,
): AgentNS.FinishReason {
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
          t("无法识别 incomplete_details.reason「{reason}」", {
            reason: response.incomplete_details?.reason ?? "none",
          }),
        );
    }
  }

  throw new AgentError(
    "stream-failed",
    t("无法识别响应中的 status「{status}」", { status: response.status ?? "none" }),
  );
}

function plainText(message: AgentNS.Message): string | undefined {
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
