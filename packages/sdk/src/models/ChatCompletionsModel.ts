/** chat-completions 这一族：一个模型名字、一个端点地址、一把钥匙；请求体三个键，回来的是一条 SSE。 */
import {
  AgentError,
  AgentNS,
  Model,
  type ChatRequest,
  type ModelDeclaration,
} from "@ai-zen/agents-core";

import { fetchEventSource, type EventSourceMessage } from "@ai-zen/node-fetch-event-source";

import { describe } from "../shared/document.js";
import { eventsFrom } from "./eventStream.js";

/**
 * 图片块变成出网形状要的那两格，由素材域递进来。
 *
 * 两个口都是同步的，因为方言本身是同步的：它在拼请求体的那一拍里没有 await 可用，也不该有 ——
 * 出网路上做一次 IO，同一段历史重发一次的请求体就与前一次不再逐字节相同，前缀缓存再也命不中。
 * 字节能同步拿到，是因为唤醒时素材域已经把这一段用到的都装进内存了。
 */
export interface ModelAssetSource {
  /** 这一份素材在这一台端点上已经有 file_id 了没有；有就一定发它（省请求体） */
  fileIdOf(assetId: string, endpointId: string): string | undefined;
  /** 素材的字节与类型；内存与库里都没有时给 `undefined`，由方言报一句错而不是静默丢图 */
  contentOf(assetId: string): { readonly bytes: Uint8Array; readonly mimeType: string } | undefined;
}

export interface ChatCompletionsModelOptions {
  readonly id: string;
  readonly declaration: ModelDeclaration;
  /** 端点根地址，形如 `http://host:port/v1`；`/chat/completions` 由这一层拼上 */
  readonly baseUrl: string;
  readonly apiKey: string;
  /** 这一台模型在配置里的端点 id：`file_id` 是端点维度的资源，查那一张表要用它 */
  readonly endpointId?: string;
  /** 图片块怎么变成出网形状；不传就是这一台模型发不出图 */
  readonly assets?: ModelAssetSource;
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
  private readonly endpointId: string | undefined;
  private readonly assets: ModelAssetSource | undefined;

  constructor(options: ChatCompletionsModelOptions) {
    super();
    this.id = options.id;
    this.declaration = options.declaration;
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.endpointId = options.endpointId;
    this.assets = options.assets;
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
      messages: request.messages.map((message) => this.wireMessage(message)),
      // 一把工具都没有时不带这一格：带上一个空数组，有的端点会当成「声明了零个工具」而拒绝
      ...(request.tools.length === 0 ? {} : { tools: request.tools }),
    };
  }

  /**
   * 一条消息出网时的样子。白名单只放这一族认得的格：本地的消息 id、时间、用量一概不出去。
   * `index` 那一格也不出去：它只在拼的过程中有用，发出去会让同一段历史的请求体随拼法而变。
   */
  private wireMessage(message: AgentNS.Message): Record<string, unknown> {
    const wire: Record<string, unknown> = {
      role: message.role,
      // 正文可能是「一整句话」（历史里最常见的那一种），也可能是一组块；字符串原样发
      content:
        typeof message.content === "string" || message.content === undefined
          ? message.content
          : this.wireContent(message.content),
    };
    if (message.tool_calls !== undefined && message.tool_calls.length > 0) {
      wire.tool_calls = message.tool_calls.map(wireToolCall);
    }
    // `role: "tool"` 那一条必须带这一格：少了它，端点分不清这条结果答的是哪一次调用
    if (message.tool_call_id !== undefined) wire.tool_call_id = message.tool_call_id;
    return wire;
  }

  /**
   * 正文出网：全是文本就是那一串，带图就换成一块一块的数组。
   * 这里会出什么错：一律发数组 —— 纯文字的请求体也跟着变，前缀缓存从第一个字就命不中。
   */
  private wireContent(blocks: readonly AgentNS.MessageContentSection[]): string | unknown[] {
    if (blocks.every((block) => block.type === "text")) return textOf(blocks);

    const parts: unknown[] = [];
    for (const block of blocks) {
      if (block.type === "text") {
        parts.push({ type: "text", text: block.text });
        continue;
      }
      if (block.type === "image") {
        parts.push(this.wireImage(block));
        continue;
      }
      // 已经是出网形状的段（`image_url` / 文件块）原样发：它们只在这段历史本来就存了出网段时出现
      parts.push(block);
    }
    return parts;
  }

  /**
   * 图片块：查得到 `file_id` 就发厂商的文件块，查不到就把字节拼成 base64。
   * 支持 Files API 的端点同样收 base64，所以这一步永远有解：不补传、不判端点认不认 Files API、
   * 也没有降级路径 —— 多一条分支就多一种「这台端点上能发、那台发不出」的差别。
   * 这里会出什么错：字节不在就静默跳过这一块，模型看不见那张图却照常作答，读起来像它看过。
   */
  private wireImage(block: AgentNS.AssetImageSection): Record<string, unknown> {
    if (this.endpointId !== undefined) {
      const fileId = this.assets?.fileIdOf(block.assetId, this.endpointId);
      if (fileId !== undefined) return { type: "file", file: { file_id: fileId } };
    }
    const content = this.assets?.contentOf(block.assetId);
    if (content === undefined) {
      throw new AgentError(
        "asset-unsupported",
        `Cannot send image "${block.assetId}": its bytes are not loaded`,
      );
    }
    const mime = block.mimeType ?? content.mimeType;
    return {
      type: "image_url",
      image_url: { url: `data:${mime};base64,${Buffer.from(content.bytes).toString("base64")}` },
    };
  }

  protected async post(
    body: unknown,
    signal?: AbortSignal,
  ): Promise<AsyncIterable<EventSourceMessage>> {
    /**
     * 传输层失败（连不上、DNS、连接被掐）与「端点回了一个错状态」是两件事，但调用方只关心
     * 「这一次请求没成」：两者都折成 `request-failed`，句子带上端点与原因。
     * 这里会出什么错：不折的话抛上来的是 `TypeError`，落到线上变成 `internal`——
     * 客户端分不出「端点不可达」与「宿主自己的 bug」。
     */
    return eventsFrom(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    });
  }

  /**
   * 按事件切分（空行分隔），每个事件里的 `data:` 行才带载荷；`[DONE]` 收尾。
   * 这里会出什么错：按数据块边界切分而不是按事件边界，一个事件的 JSON 被拆在两个数据块里时
   * `JSON.parse` 直接抛，而端点那一侧完全正常。
   */
  /**
   * 这一面的错误信封：`{ error: { message } }`，传输层的库还会把状态码挂在 `status` 上。
   * 认不出信封时退回原错误的句子 —— 客户端至少看到一句能读的话，而不是一个空字符串。
   */
  protected formatError(error: unknown, code: "request-failed"): AgentError {
    if (error instanceof AgentError) return error;
    const wire = error as { status?: number; message?: string; error?: { message?: string } };
    const message = wire?.error?.message ?? wire?.message ?? String(error);
    const status = typeof wire?.status === "number" ? `HTTP ${wire.status}: ` : "";
    return new AgentError(code, `${status}${message}`, { cause: error });
  }

  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta> {
    for await (const raw of stream) {
      const data = (raw as { readonly data?: unknown }).data;
      if (typeof data !== "string") continue;
      if (data === "[DONE]") return;
      const delta = readDelta(data);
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
    delta.content = content;
  }

  const role = choice?.delta?.role;
  if (typeof role === "string" && isRole(role)) delta.role = role;

  const pieces = readToolCalls(choice?.delta?.tool_calls);
  if (pieces !== undefined) delta.tool_calls = pieces;

  const finishReason = choice?.finish_reason;
  if (typeof finishReason === "string" && finishReason !== "") {
    delta.finish_reason = formatFinishReason(finishReason);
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

/**
 * 这一族的结束原因 → 内核那六格。
 * 认不出来的不猜：把它当成一次失败的流报出去 —— 客户端按一个猜出来的 `stop` 画完这一轮，
 * 而模型其实是被截断的，用户看到的是「它答完了」。
 */
function formatFinishReason(reason: string): AgentNS.FinishReason {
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
      throw new AgentError("stream-failed", `Cannot read finish_reason "${reason}"`);
  }
}

function isRole(value: string): value is AgentNS.Role {
  return value === "system" || value === "user" || value === "assistant" || value === "tool";
}

/**
 * 一条消息的正文全是文本时的那一串：按顺序直接相连，不加分隔符。
 * 带图的那些走 `wireContent` 的数组那一支，不进这里。
 */
function textOf(blocks: readonly AgentNS.MessageContentSection[]): string {
  let text = "";
  for (const block of blocks) {
    if (block.type === "text") text += block.text;
  }
  return text;
}
