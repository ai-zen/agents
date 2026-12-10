/** chat-completions 这一族：一个模型名字、一个端点地址、一把钥匙；请求体三个键，回来的是一条 SSE。 */
import {
  AgentError,
  Model,
  type AgentNS,
  type ChatRequest,
  type ModelDeclaration,
} from "@ai-zen/agents-core";

export interface ChatCompletionsModelOptions {
  readonly id: string;
  readonly declaration: ModelDeclaration;
  /** 端点根地址，形如 `http://host:port/v1`；`/chat/completions` 由这一层拼上 */
  readonly baseUrl: string;
  readonly apiKey: string;
}

/** 端点回来的一个 chunk：只认这一趟用得上的那几格 */
interface WireChunk {
  choices?: {
    delta?: { content?: string | null; role?: string | null };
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
   * 消息按字段白名单重建：出网的只有 `role` 与 `content`。
   * 这里会出什么错：整条消息铺进请求体，本地的 `id` 与 `createdAt` 会跟着出去，同一段历史每次
   * 请求体都不一样 —— 前缀缓存再也命不中，而这一层看不出任何异常。
   */
  protected formatBody(request: ChatRequest): unknown {
    return {
      model: this.id,
      stream: true,
      // 末帧的 `usage` 只有端点被要求时才发；少了这一格，用量永远记不上
      stream_options: { include_usage: true },
      messages: request.messages.map((message) => ({
        role: message.role,
        content: textOf(message.content),
      })),
      // 工具声明的翻译不属于这一笔：`request.tools` 恒为空，请求体里没有这一格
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

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
