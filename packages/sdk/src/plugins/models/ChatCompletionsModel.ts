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

export type { ModelAssetSource } from "./EndpointModel.js";

interface WireToolCall {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface WireChunk {
  choices?: {
    delta?: {
      content?: string | null;
      role?: string | null;
      tool_calls?: WireToolCall[];

      reasoning_content?: string | null;

      reasoning_details?: unknown[] | null;
    };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  } | null;
}

export class ChatCompletionsModel extends EndpointModel {
  protected readonly facePath = "/chat/completions";

  readonly systemMessages = "in-place";

  protected async formatBody(request: ChatRequest, stream = true): Promise<unknown> {
    return {
      ...this.formatParams(request.params),

      model: this.wireName,
      ...(stream
        ? {
            stream: true,

            stream_options: { include_usage: true },
          }
        : {}),
      messages: await this.formatMessages(request.messages),

      ...(request.tools.length === 0 ? {} : { tools: request.tools }),
    };
  }

  protected textOfComplete(payload: unknown): string {
    const content = (payload as { choices?: { message?: { content?: unknown } }[] } | null)
      ?.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    let text = "";
    for (const part of content) {
      const section = part as { type?: unknown; text?: unknown };
      if (section.type === "text" && typeof section.text === "string") text += section.text;
    }
    return text;
  }

  private async formatMessages(
    messages: readonly AgentNS.Message[],
  ): Promise<Record<string, unknown>[]> {
    const wire: Record<string, unknown>[] = [];
    for (const message of messages) {
      const content = message.content;

      if (message.role === AgentNS.Role.Tool && Array.isArray(content)) {
        wire.push(...(await this.wireToolResult(message, content)));
        continue;
      }
      wire.push(await this.wireMessage(message));
    }
    return wire;
  }

  private async wireMessage(message: AgentNS.Message): Promise<Record<string, unknown>> {
    const wire: Record<string, unknown> = {
      role: message.role,

      content:
        typeof message.content === "string" || message.content === undefined
          ? message.content
          : await this.wireContent(message.content),
    };
    if (message.tool_calls !== undefined && message.tool_calls.length > 0) {
      wire.tool_calls = message.tool_calls.map(wireToolCall);
    }

    if (message.tool_call_id !== undefined) wire.tool_call_id = message.tool_call_id;

    const reasoningText = message.reasoning?.text;
    if (reasoningText !== undefined) wire.reasoning_content = reasoningText;
    const receipts = this.receiptsForWire(message);
    if (receipts !== undefined) wire.reasoning_details = receipts;
    return wire;
  }

  private async wireToolResult(
    message: AgentNS.Message,
    blocks: readonly AgentNS.MessageContentSection[],
  ): Promise<Record<string, unknown>[]> {
    const texts: string[] = [];
    const media: AgentNS.MessageContentSection[] = [];
    for (const block of blocks) {
      if (block.type === "text") texts.push(block.text);
      else media.push(block);
    }

    const tool: Record<string, unknown> = {
      role: message.role,

      content: texts.join("\n"),
    };
    if (message.tool_call_id !== undefined) tool.tool_call_id = message.tool_call_id;
    if (media.length === 0) return [tool];

    const sections = await Promise.all(media.map((block) => this.wireSection(block)));
    return [
      tool,
      {
        role: AgentNS.Role.User,
        content: [
          { type: "text", text: `[${message.tool_call_id ?? "工具"} 的输出]` },
          ...sections,
        ],
      },
    ];
  }

  private receiptsForWire(message: AgentNS.Message): AgentNS.ReasoningReceipt[] | undefined {
    const receipts = message.reasoning?.receipts;
    if (receipts === undefined || receipts.length === 0) return undefined;
    if (message.model_id !== this.id) return undefined;
    return receipts;
  }

  private async wireContent(
    blocks: readonly AgentNS.MessageContentSection[],
  ): Promise<string | unknown[]> {
    if (blocks.every((block) => block.type === "text")) return textOf(blocks);
    return Promise.all(blocks.map((block) => this.wireSection(block)));
  }

  private async wireSection(block: AgentNS.MessageContentSection): Promise<unknown> {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "image") return await this.wireImage(block);
    return block;
  }

  private async wireImage(block: AgentNS.AssetImageSection): Promise<Record<string, unknown>> {
    const asset = await this.wireAsset(block);
    if ("fileId" in asset) return { type: "file", file: { file_id: asset.fileId } };
    return { type: "image_url", image_url: { url: asset.url } };
  }

  protected formatParams(params: ChatParams | undefined): Record<string, unknown> {
    const wire: Record<string, unknown> = {};

    if (params === undefined) return wire;
    if (params.max_output_tokens !== undefined) wire.max_tokens = params.max_output_tokens;
    if (params.reasoning_level !== undefined) {
      Object.assign(wire, this.formatReasoningLevel(params.reasoning_level));
    }
    if (params.temperature !== undefined) wire.temperature = params.temperature;
    if (params.stop !== undefined) wire.stop = params.stop;
    return wire;
  }

  protected formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    return { reasoning_effort: level };
  }

  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta> {
    for await (const raw of stream) {
      const data = (raw as { readonly data?: unknown }).data;
      if (typeof data !== "string") continue;
      if (data === "[DONE]") return;
      const delta = readDelta(data, this.t);
      if (delta !== undefined) yield delta;
    }
  }
}

function wireToolCall(call: AgentNS.ToolCall): Record<string, unknown> {
  return {
    id: call.id ?? "",
    type: call.type ?? "function",
    function: {
      name: call.function?.name ?? "",
      arguments: call.function?.arguments ?? "",
    },
  };
}

function readToolCalls(
  pieces: readonly WireToolCall[] | undefined,
): AgentNS.ToolCall[] | undefined {
  if (!Array.isArray(pieces) || pieces.length === 0) return undefined;
  const calls: AgentNS.ToolCall[] = [];
  for (const piece of pieces) {
    const call: AgentNS.ToolCall = {};
    if (typeof piece.index === "number") call.index = piece.index;
    if (typeof piece.id === "string" && piece.id !== "") call.id = piece.id;
    if (typeof piece.type === "string" && piece.type !== "") call.type = piece.type;
    const name = piece.function?.name;
    const argument = piece.function?.arguments;
    if (name !== undefined || argument !== undefined) {
      call.function = {
        ...(name === undefined ? {} : { name }),
        ...(argument === undefined ? {} : { arguments: argument }),
      };
    }
    calls.push(call);
  }
  return calls;
}

function readReceipts(pieces: unknown): AgentNS.ReasoningReceipt[] | undefined {
  if (!Array.isArray(pieces) || pieces.length === 0) return undefined;
  const receipts: AgentNS.ReasoningReceipt[] = [];
  for (const piece of pieces) {
    if (typeof piece !== "object" || piece === null) continue;
    receipts.push(piece as AgentNS.ReasoningReceipt);
  }
  return receipts.length === 0 ? undefined : receipts;
}

function readDelta(payload: string, t: Translator): AgentNS.Delta | undefined {
  let chunk: WireChunk;
  try {
    chunk = JSON.parse(payload) as WireChunk;
  } catch (cause) {
    throw new AgentError(
      "stream-failed",
      t("无法解析流中的分片：{why}", { why: describe(cause) }),
      {
        cause,
      },
    );
  }

  const delta: AgentNS.Delta = {};
  const choice = chunk.choices?.[0];

  const content = choice?.delta?.content;
  if (typeof content === "string" && content !== "") {
    delta.content = content;
  }

  const role = choice?.delta?.role;
  if (typeof role === "string" && isRole(role)) delta.role = role;

  const pieces = readToolCalls(choice?.delta?.tool_calls);
  if (pieces !== undefined) delta.tool_calls = pieces;

  const reasoningText = choice?.delta?.reasoning_content;
  if (typeof reasoningText === "string" && reasoningText !== "") {
    delta.reasoning = { text: reasoningText };
  }
  const receipts = readReceipts(choice?.delta?.reasoning_details);
  if (receipts !== undefined) {
    delta.reasoning = { ...delta.reasoning, receipts };
  }

  const finishReason = choice?.finish_reason;
  if (typeof finishReason === "string" && finishReason !== "") {
    delta.finish_reason = formatFinishReason(finishReason, t);
  }

  const usage = chunk.usage;
  if (
    usage !== null &&
    usage !== undefined &&
    typeof usage.prompt_tokens === "number" &&
    typeof usage.completion_tokens === "number" &&
    typeof usage.total_tokens === "number"
  ) {
    delta.usage = {
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      total_tokens: usage.total_tokens,
    };
  }

  return Object.keys(delta).length > 0 ? delta : undefined;
}

function formatFinishReason(reason: string, t: Translator): AgentNS.FinishReason {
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
      throw new AgentError("stream-failed", t("无法识别 finish_reason「{reason}」", { reason }));
  }
}

function isRole(value: string): value is AgentNS.Role {
  return value === "system" || value === "user" || value === "assistant" || value === "tool";
}

function textOf(blocks: readonly AgentNS.MessageContentSection[]): string {
  let text = "";
  for (const block of blocks) {
    if (block.type === "text") text += block.text;
  }
  return text;
}
