/**
 * chat-completions 这一族：一个模型名字、一个端点地址、一把钥匙；请求体三个键，回来的是一条 SSE。
 *
 * 这一面有两处摆法是它自己的，另两面不是这么摆的：
 * - 工具消息只收文本段（OpenAI 规范里 `ChatCompletionToolMessageParam.content` 是
 *   `string | Array<TextPart>`）。工具结果里的图与文件由 {@link ChatCompletionsModel.wireToolResult}
 *   抬到紧跟的一条 user 消息上 —— 原样塞在 `tool` 消息里时，有的端点直接回 400（旧版
 *   `ChatCompletionsModel.ts:11-17` 的文件头写的是同一件事）；
 * - 思考分两格回传：明文进 `reasoning_content`，凭证进 `reasoning_details`，两半互不替代
 *  （旧版 `formatMessages`，`ChatCompletionsModel.ts:170-190` 那一份）。
 */
import {
  AgentError,
  AgentNS,
  type ChatParams,
  type ChatRequest,
  type ReasoningLevel,
} from "@ai-zen/agents-core";

import { describe } from "../app/document.js";
import { EndpointModel, type EndpointModelOptions } from "./EndpointModel.js";

export type { ModelAssetSource } from "./EndpointModel.js";

/** 这一族的构造参数与 `responses` 那一族完全同一份：端点、头、素材、会话标识（见 `EndpointModel`） */
export type ChatCompletionsModelOptions = EndpointModelOptions;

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
      /** 思考的明文（zhipu / deepseek 等在这一格上流式发） */
      reasoning_content?: string | null;
      /** 思考的凭证：这一片新给的几项，原样收，回传时原样发 */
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
  /**
   * `wireMessage` 把 `role: message.role` 原样发出去：一条 system 消息在 `messages` 数组里就占它自己的
   * 那个位子，历史中途那一条的位置因此保得住。
   */
  readonly systemMessages = "in-place";

  /**
   * 请求体：参数先铺、信封那几个键自己定，`messages` 由 {@link formatMessages} 摆。
   * `stream` 为假是 `EndpointModel.complete` 那一趟（不流式、不带工具）：那两格流式专用的键不出现，
   * 否则端点回的是一条 SSE，而那一趟按整份 JSON 读。
   * 这里会出什么错：`model` 写成配置 id 时端点回 404「模型不存在」——那个 id 是配置里那把钥匙，
   * 不是端点认的名字（两格在 `EndpointModel` 上分开）。
   */
  protected formatBody(request: ChatRequest, stream = true): unknown {
    return {
      // 参数排在最前：信封那几个键是自己定的，参数表以后添了什么都不会把信封顶掉。
      // `params` 空着时这一铺一个键都不多，请求体与前一次逐字节相同
      ...this.formatParams(request.params),
      // 出网名，不是配置 id：`Model.id` 那一格留给凭证归属（`message.modelId === this.id`）
      model: this.wireName,
      ...(stream
        ? {
            stream: true,
            // 末帧的 `usage` 只有端点被要求时才发；少了这一格，用量永远记不上
            stream_options: { include_usage: true },
          }
        : {}),
      messages: this.formatMessages(request.messages),
      // 一把工具都没有时不带这一格：带上一个空数组，有的端点会当成「声明了零个工具」而拒绝
      ...(request.tools.length === 0 ? {} : { tools: request.tools }),
    };
  }

  /**
   * 非流式那一份的正文：`choices[0].message.content`（流里那一格叫 `choices[0].delta.content`，
   * 只差一级）。段数组也收：非流式回话带图时 `content` 是一组 `{type: "text", text}`。
   */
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

  /**
   * 整段历史 → `messages`。一条中性消息可能铺成两条（带媒体的工具结果：`tool` 一条、紧跟的 `user`
   * 一条），所以这里是一条一条往外推，而不是逐条一一对应。
   *
   * 一次几条工具结果时旧版不合并：带媒体的每一条各自跟一条 user 消息（`tool` / `user` / `tool` /
   * `user`）。messages 面那种「连续几条合成一条 user」是那一族的要求，这一面没有。
   */
  private formatMessages(messages: readonly AgentNS.Message[]): Record<string, unknown>[] {
    const wire: Record<string, unknown>[] = [];
    for (const message of messages) {
      const content = message.content;
      // 只有工具结果的段数组要拆：其余角色的段数组（正文里的图）留在原处，`wireContent` 认得
      if (message.role === AgentNS.Role.Tool && Array.isArray(content)) {
        wire.push(...this.wireToolResult(message, content));
        continue;
      }
      wire.push(this.wireMessage(message));
    }
    return wire;
  }

  /**
   * 一条消息出网时的样子。白名单只放这一族认得的格：本地的消息 id、时间、用量一概不出去。
   * `index` 那一格也不出去：它只在拼的过程中有用，发出去会让同一段历史的请求体随拼法而变。
   * 图片块上的尺寸与名字同此（见 {@link wireSection}）。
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

    // 思考的两半各走各的：明文照发（旧版同一个位置，换过模型之后也照发），凭证只回传本模型产出的
    // 那一份。少了后一格，zhipu / deepseek 那种「多轮里要看见自己上一轮怎么想的」的模型每一次都从
    // 一片空白起（旧版 `ChatCompletionsModel.ts:186-187`）
    const reasoningText = message.reasoning?.text;
    if (reasoningText !== undefined) wire.reasoning_content = reasoningText;
    const receipts = this.receiptsForWire(message);
    if (receipts !== undefined) wire.reasoning_details = receipts;
    return wire;
  }

  /**
   * 一条工具结果的段数组：文本留在 `tool` 消息里，其余的媒体抬到紧跟的一条 `user` 消息上。
   *
   * 这一面的工具消息只收文本段，图片写在里面时有的端点直接回 400（旧版实测智谱的无视觉模型，
   * 以及最初那批 422 的后端）。抬到 user 消息上是三个面里唯一到处都通的摆法，所以它在这一面
   * 是定规，不是退路（旧版 `ChatCompletionsModel.ts:201-229` 的 `formatToolResult`）。
   *
   * 那句说明是旧版的原话（`ChatCompletionsModel.ts:224` 的 `[<tool_call_id> 的输出]`，没有 id 时用
   * 「工具」）：模型要靠它认出这张图
   * 答的是哪一次调用，换一句它就得自己猜。
   * 这里会出什么错：把图留在这条 `tool` 消息里，有的端点整条请求回 400；而图直接丢掉时模型看不见
   * 那张图却照常作答，读起来像它看过。
   */
  private wireToolResult(
    message: AgentNS.Message,
    blocks: readonly AgentNS.MessageContentSection[],
  ): Record<string, unknown>[] {
    const texts: string[] = [];
    const media: AgentNS.MessageContentSection[] = [];
    for (const block of blocks) {
      if (block.type === "text") texts.push(block.text);
      else media.push(block);
    }

    const tool: Record<string, unknown> = {
      role: message.role,
      // 一句都没有时给空串：这里编一句话，等于替工具说了它没说过的话（旧版同一处）
      content: texts.join("\n"),
    };
    if (message.tool_call_id !== undefined) tool.tool_call_id = message.tool_call_id;
    if (media.length === 0) return [tool];

    return [
      tool,
      {
        role: AgentNS.Role.User,
        content: [
          { type: "text", text: `[${message.tool_call_id ?? "工具"} 的输出]` },
          ...media.map((block) => this.wireSection(block)),
        ],
      },
    ];
  }

  /**
   * 一条 assistant 消息的思考凭证里，哪些能回传给这次要请求的模型。
   *
   * 凭证绑着产出方，交给别的模型会被直接拒（服务方的原话是
   * `Responses continuation requires its original connection and model`；旧版
   * `ChatCompletionsModel.ts:255-261` 的 `receiptsForWire` 是同一份）。一段会话换过模型之后，
   * 历史里必然躺着上一个模型留下的凭证 —— 判据是 `message.modelId`，写它的是内核
   * （`Agent.ts:1489`，填的是 `Model.id`，也就是配置里那条模型的 id）。
   * 消息上没有 `modelId`（装凭证之前的那些）就无从归属，不回传。
   */
  private receiptsForWire(message: AgentNS.Message): AgentNS.ReasoningReceipt[] | undefined {
    const receipts = message.reasoning?.receipts;
    if (receipts === undefined || receipts.length === 0) return undefined;
    if (message.modelId !== this.id) return undefined;
    return receipts;
  }

  /**
   * 正文出网：全是文本就是那一串，带图就换成一块一块的数组。
   * 这里会出什么错：一律发数组 —— 纯文字的请求体也跟着变，前缀缓存从第一个字就命不中。
   */
  private wireContent(blocks: readonly AgentNS.MessageContentSection[]): string | unknown[] {
    if (blocks.every((block) => block.type === "text")) return textOf(blocks);
    return blocks.map((block) => this.wireSection(block));
  }

  /**
   * 一段正文出网的形状：文本原样、本机素材块折成这一面的两种段（`file` / `image_url`）、
   * 已经是出网形状的段（`image_url` / 文件块）原样发 —— 它们只在这段历史本来就存了出网段时出现。
   *
   * 工具结果抬上去的那几张图走的是同一个方法：两条路上摆法只有一份，改一处两边都改
   *（旧版那一条路上过的是 `formatContentSection`，`ChatCompletionsModel.ts:225`）。
   *
   * 每一段都是**现摆的新对象**，一个本地格都不带：本机素材块上的尺寸与名字（`width` / `height` /
   * `label`）是给界面排版用的，服务方那边没有它们的位子（`TRD.md` §7 的字段白名单）。措辞成
   * `...block` 那样摊一下，这三格就跟着请求体出去了 —— 它们一变（名字换一个、尺寸这次量得出
   * 下一次量不出），同一个资产的请求体就不再逐字节相同，前缀缓存从那一格起全失效。
   */
  private wireSection(block: AgentNS.MessageContentSection): unknown {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "image") return this.wireImage(block);
    return block;
  }

  /**
   * 图片块：查得到 `file_id` 就发厂商的文件块，查不到就把字节拼成 base64（两种可能由
   * `EndpointModel.wireAsset` 判一次，两个面各自摆自己的段名）。
   * 这里会出什么错：字节不在就静默跳过这一块，模型看不见那张图却照常作答，读起来像它看过。
   */
  private wireImage(block: AgentNS.AssetImageSection): Record<string, unknown> {
    const asset = this.wireAsset(block);
    if ("fileId" in asset) return { type: "file", file: { file_id: asset.fileId } };
    return { type: "image_url", image_url: { url: asset.url } };
  }

  /**
   * 参数 → 这一面认的那几个键。次序就是旧版那个对象的次序，键名变的是方言那一格。
   * `params` 空着时这一铺一个键都不多，请求体与前一次逐字节相同。
   *
   * 档位那一格过 {@link formatReasoningLevel}：同一个档位在各家的写法不同，覆盖点只有那一处
   * （旧版 `ChatCompletionsModel.ts:154-164`：`reasoning_effort` 先删掉，再铺方言给的那一份）。
   */
  protected formatParams(params: ChatParams | undefined): Record<string, unknown> {
    const wire: Record<string, unknown> = {};
    // 参数表可以整张缺席（`params` 在调用侧是可选的那一格）：它是这条链上唯一读参数表的地方，
    // 容错就容在这里。空表与缺席是同一件事 —— 一个键都不多，请求体与前一次逐字节相同。
    if (params === undefined) return wire;
    if (params.maxOutputTokens !== undefined) wire.max_tokens = params.maxOutputTokens;
    if (params.reasoningLevel !== undefined) {
      Object.assign(wire, this.formatReasoningLevel(params.reasoningLevel));
    }
    if (params.temperature !== undefined) wire.temperature = params.temperature;
    if (params.stop !== undefined) wire.stop = params.stop;
    return wire;
  }

  /**
   * 一个档位 → 这一面的写法。缺省就是一个 `reasoning_effort`；方言在这里加开关或换键
   * （旧版 `ChatCompletionsModel.ts:161-163`）。
   */
  protected formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    return { reasoning_effort: level };
  }

  /**
   * 按事件切分（空行分隔），每个事件里的 `data:` 行才带载荷；`[DONE]` 收尾。
   * 这里会出什么错：按数据块边界切分而不是按事件边界，一个事件的 JSON 被拆在两个数据块里时
   * `JSON.parse` 直接抛，而端点那一侧完全正常。
   */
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

/**
 * 一片里的思考凭证：每一项都是厂商自己的形状，原样收（`AgentNS.ReasoningReceipt` 就是一格自由对象）。
 * 认不出的项（不是对象的那些）跳过 —— 把一个字符串塞进 `receipts`，回传时端点会拒整条请求。
 * 交回 `undefined` 表示这一片没带凭证。
 */
function readReceipts(pieces: unknown): AgentNS.ReasoningReceipt[] | undefined {
  if (!Array.isArray(pieces) || pieces.length === 0) return undefined;
  const receipts: AgentNS.ReasoningReceipt[] = [];
  for (const piece of pieces) {
    if (typeof piece !== "object" || piece === null) continue;
    receipts.push(piece as AgentNS.ReasoningReceipt);
  }
  return receipts.length === 0 ? undefined : receipts;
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
    throw new AgentError("stream-failed", `读不出流里的这一片：${describe(cause)}`, { cause });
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

  // 思考的两半：明文与凭证各收各的，一片里可能只有一半（旧版 `ChatCompletionsModel.ts:108-114`
  // 同一个位置、同一个分法）。明文进 `reasoning.text`（内核往下接），凭证进 `reasoning.receipts`
  // （内核按 `id` 去重）。这一格不收，chat 面上的思考从头到尾都进不了消息，回传那一半也就无从谈起。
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
      throw new AgentError("stream-failed", `认不出 finish_reason「${reason}」`);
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
