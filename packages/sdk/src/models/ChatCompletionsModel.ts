/** chat-completions 这一族：一个模型名字、一个端点地址、一把钥匙；请求体三个键，回来的是一条 SSE。 */
import {
  AgentError,
  Model,
  type AgentNS,
  type ChatRequest,
  type ModelDeclaration,
} from "@ai-zen/agents-core";

import { describe } from "../shared/document.js";

export interface ChatCompletionsModelOptions {
  readonly id: string;
  readonly declaration: ModelDeclaration;
  /** 端点根地址，形如 `http://host:port/v1`；`/chat/completions` 由这一层拼上 */
  readonly baseUrl: string;
  readonly apiKey: string;
}

/** 流里的一片工具调用：`index` 归位，`function.arguments` 一段一段拼 */
interface WireToolCall {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

/** 端点回来的一个 chunk：只认这一趟用得上的那几格 */
interface WireChunk {
  choices?: {
    delta?: {
      content?: string | null;
      role?: string | null;
      tool_calls?: WireToolCall[];
    };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  } | null;
}

export class ChatCompletionsModel extends Model {
  readonly id: string;
  readonly declaration: ModelDeclaration;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(options: ChatCompletionsModelOptions) {
    super();
    this.id = options.id;
    this.declaration = options.declaration;
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
  }

  /**
   * 消息按字段白名单重建：出网的只有 `role`、`content`，以及工具那一对（`tool_calls` / `tool_call_id`）。
   * 这里会出什么错：整条消息铺进请求体，本地的 `id` 与 `createdAt` 会跟着出去，同一段历史每次
   * 请求体都不一样 —— 前缀缓存再也命不中，而这一层看不出任何异常。
   */
  protected formatBody(request: ChatRequest): unknown {
    return {
      model: this.id,
      stream: true,
      // 末帧的 `usage` 只有端点被要求时才发；少了这一格，用量永远记不上
      stream_options: { include_usage: true },
      messages: request.messages.map((message) => wireMessage(message)),
      // 一把工具都没有时不带这一格：带上一个空数组，有的端点会当成「声明了零个工具」而拒绝
      ...(request.tools.length === 0 ? {} : { tools: request.tools }),
    };
  }

  protected async post(body: unknown, signal?: AbortSignal): Promise<Response> {
    /**
     * 传输层失败（连不上、DNS、连接被掐）与「端点回了一个错状态」是两件事，但调用方只关心
     * 「这一次请求没成」：两者都折成 `request-failed`，句子带上端点与原因。
     * 这里会出什么错：不折的话抛上来的是 `TypeError`，落到线上变成 `internal`——
     * 客户端分不出「端点不可达」与「宿主自己的 bug」。
     */
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (cause) {
      if (signal?.aborted === true) throw cause;
      throw new AgentError("request-failed", `Cannot reach ${this.baseUrl}: ${describe(cause)}`);
    }

    if (!response.ok) {
      // 端点自己那句话通常已经说清是哪个参数不对，压成一行带出来比只报状态码有用
      const detail = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300);
      throw new AgentError(
        "request-failed",
        `Cannot read response: HTTP ${response.status}${detail === "" ? "" : ` ${detail}`}`,
      );
    }
    return response;
  }

  /**
   * 按事件切分（空行分隔），每个事件里的 `data:` 行才带载荷；`[DONE]` 收尾。
   * 这里会出什么错：按数据块边界切分而不是按事件边界，一个事件的 JSON 被拆在两个数据块里时
   * `JSON.parse` 直接抛，而端点那一侧完全正常。
   */
  protected async *formatStream(response: Response): AsyncIterable<AgentNS.Delta> {
    const body = response.body;
    if (body === null) {
      throw new AgentError("stream-failed", "Cannot read stream: the response has no body");
    }

    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const event = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of event.split("\n")) {
            const payload = dataPayload(line);
            if (payload === undefined) continue;
            if (payload === "[DONE]") return;
            const delta = readDelta(payload);
            if (delta !== undefined) yield delta;
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch (cause) {
      if (cause instanceof AgentError) throw cause;
      throw new AgentError("stream-failed", `Cannot read stream: ${describe(cause)}`, { cause });
    }
  }
}

/**
 * 一条消息出网时的样子。白名单只放这一族认得的格：本地的消息 id、时间、用量一概不出去。
 * `index` 那一格也不出去：它只在拼的过程中有用，发出去会让同一段历史的请求体随拼法而变。
 */
function wireMessage(message: AgentNS.Message): Record<string, unknown> {
  const wire: Record<string, unknown> = {
    role: message.role,
    content: textOf(message.content),
  };
  if (message.tool_calls !== undefined && message.tool_calls.length > 0) {
    wire.tool_calls = message.tool_calls.map(wireToolCall);
  }
  // `role: "tool"` 那一条必须带这一格：少了它，端点分不清这条结果答的是哪一次调用
  if (message.tool_call_id !== undefined) wire.tool_call_id = message.tool_call_id;
  return wire;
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

/**
 * 一片里的工具调用分片：只搬这一族给得出的那几格，缺的格不落成 `undefined` 键。
 * 交回 `undefined` 表示这一片没带工具调用。
 */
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

/** 一行里 `data:` 之后的那一段；不是 data 行给 undefined。行尾的 `\r` 属于行分隔符，不属于载荷 */
function dataPayload(line: string): string | undefined {
  const bare = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (!bare.startsWith("data:")) return undefined;
  const payload = bare.slice("data:".length);
  return payload.startsWith(" ") ? payload.slice(1) : payload;
}

/** 一个 chunk 译成增量；这个 chunk 什么都没带时给 undefined，空片对下游没有意义 */
function readDelta(payload: string): AgentNS.Delta | undefined {
  let chunk: WireChunk;
  try {
    chunk = JSON.parse(payload) as WireChunk;
  } catch (cause) {
    throw new AgentError("stream-failed", `Cannot read chunk: ${describe(cause)}`, { cause });
  }

  const delta: AgentNS.Delta = {};
  const choice = chunk.choices?.[0];

  const content = choice?.delta?.content;
  if (typeof content === "string" && content !== "") {
    delta.content = { type: "text", text: content };
  }

  const role = choice?.delta?.role;
  if (typeof role === "string" && isRole(role)) delta.role = role;

  const pieces = readToolCalls(choice?.delta?.tool_calls);
  if (pieces !== undefined) delta.tool_calls = pieces;

  const finishReason = choice?.finish_reason;
  if (typeof finishReason === "string" && finishReason !== "") delta.finish_reason = finishReason;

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

function isRole(value: string): value is AgentNS.Role {
  return value === "system" || value === "user" || value === "assistant" || value === "tool";
}

/**
 * 一条消息出网时的正文：它的文本块按顺序直接相连，不加分隔符。
 * 这里会出什么错：遇到图片块跳过不发，模型看不见那张图却照常回答，读起来像它看过 —— 出错的一方
 * 是产出侧，症状却只出现在回答里。
 */
function textOf(blocks: readonly AgentNS.ContentBlock[]): string {
  let text = "";
  for (const block of blocks) {
    if (block.type !== "text") {
      throw new AgentError(
        "asset-unsupported",
        `Cannot send ${block.type} content: the asset domain is not moved, this dialect sends text only`,
      );
    }
    text += block.text;
  }
  return text;
}
