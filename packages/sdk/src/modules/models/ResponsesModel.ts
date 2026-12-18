/**
 * responses 这一族（OpenAI 的 `/responses`）。
 *
 * 与 chat-completions 的区别不是名字，是骨架（旧版 `models/ResponsesModel.ts` 的文件头是同一份说明）：
 * - 输入是 `input` 里的条目序列（消息、函数调用、函数结果都是平级的条目），不是 `messages` 数组；
 * - 工具结果（`function_call_output`）可以直接内联图片与文件 —— 这是这一族值得走的原因：chat 面的
 *   `tool` 消息只收文本段，`ViewImageTool` 那种「工具结果里带图」的用法在那一面要靠提到 user 消息来绕；
 * - 思考以 `reasoning` 条目回传，凭证是它的 `encrypted_content`；
 * - 用量是 `input_tokens` / `output_tokens`，和在 `response.completed` 里一次给。
 *
 * 这一族一律 `store: false`：每次请求重发完整历史，状态只在本仓的消息里，服务端不存。代价是每条
 * assistant 消息都要带上那串凭证（旧版实测一条 ~2.7 KB），换来的是「会话可以搬到任何一台机器、
 * 也可以在任意时刻重放」。
 */
import {
  AgentError,
  AgentNS,
  type ChatParams,
  type ChatRequest,
  type ReasoningLevel,
} from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import { EndpointModel } from "./EndpointModel.js";

/** 端点回来的一个流事件：只认这一趟用得上的那几格 */
interface WireEvent {
  type?: string;
  /** 这一条在 `output` 里的位置（思考条目也占位，所以它不是「第几个调用」） */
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

/** 这一族的用量信封：三项合计换了名字，细分的两项也在不同的位置 */
interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
  output_tokens_details?: { reasoning_tokens?: number } | null;
}

export class ResponsesModel extends EndpointModel {
  protected readonly facePath = "/responses";
  /**
   * `formatMessages` 遇到 `Role.System` 就 `items.push({ role: "system", … })`：条目按历史的那个
   * 次序摆，system 也在它自己的位子上，位置因此保得住。
   */
  readonly systemMessages = "in-place";

  /**
   * 请求体：`input` 是条目序列，工具是扁的 `{type, name, description, parameters}`，另带两格约定。
   *
   * `include` 那一格要的是加密思考：不带它，流里只有明文摘要，下一轮就无从回传凭证
   * （旧版 `ResponsesModel.ts:72-78`）。`store: false` 与本族的取舍绑在一起：历史每次重发，
   * 服务端不留状态，也不发 `previous_response_id` —— 那一格说的是「上一次响应存在服务端，接着跑」，
   * 是另一条互斥的路。
   */
  protected formatBody(request: ChatRequest, stream = true): unknown {
    return {
      // 出网名，不是配置 id（见 `EndpointModel.wireName`）
      model: this.wireName,
      ...this.formatParams(request.params),
      input: this.formatMessages(request.messages),
      // 一把工具都没有时不带这一格（旧版这里给 `undefined`，序列化之后同样是去掉）
      ...(request.tools.length === 0 ? {} : { tools: this.formatTools(request.tools) }),
      // 非流式那一趟（`EndpointModel.complete`）不带这一格：带上它端点回的是一条 SSE
      ...(stream ? { stream: true } : {}),
      store: false,
      include: ["reasoning.encrypted_content"],
    };
  }

  /**
   * 非流式那一份的正文：`output[]` 里 `type === "message"` 的那些，正文在 `content[]` 的
   * `output_text` 段上（流式那一趟的同一件事是 `response.output_text.delta` 事件）。
   * 思考条目与函数调用条目都不是正文，跳过。
   */
  protected textOfComplete(payload: unknown): string {
    const response = payload as { error?: { message?: string }; output?: unknown[] } | null;
    // 非流式那一份把失败写在信封里（状态码可能仍是 200）：这一趟没人接工具调用，也没有别的话可说
    if (response?.error !== undefined && response.error !== null) {
      throw new AgentError(
        "request-failed",
        `端点说这一次没成：${response.error.message ?? "服务方没有说为什么"}`,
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

  /**
   * 参数 → 这一面认的那几个键（旧版 `ResponsesModel.ts:139-153`）：输出上限叫 `max_output_tokens`，
   * 档位不是一个字符串而是一个对象。
   */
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

  /** 这一族没有方言层：开不开思考由档位本身表达，没有第二个开关要摆 */
  protected formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    return { reasoning: { effort: level } };
  }

  /**
   * 中性消息 → `input` 条目。
   *
   * 一条中性消息可能铺成多个条目（assistant 的凭证条目 + 正文条目 + 每个工具调用一条），这是这一族
   * 与 chat 面在形状上最大的不同（旧版 `ResponsesModel.ts:180-227`）。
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
          // 凭证原样进，但只回传本模型产出的那些：交给别的模型会被直接拒（服务方的原话是
          // `Responses continuation requires its original connection and model`）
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

        default:
          // 认不出的角色（`unknown`）：这一族没有容器能装它，跳过。发一个编出来的角色只会换来 400
          break;
      }
    }

    return items;
  }

  /**
   * 一条消息的正文按这一面的段名重写；字符串原样。
   *
   * 四种段的摆法（旧版 `ResponsesModel.ts:232-252`）：`text` → `input_text`、`image_url` →
   * `input_image`、`file` → `input_file`、本机素材块 → 先由 `wireAsset` 折成 `file_id` 或 base64，
   * 再落到前面两种之一。每一段都是现摆的新对象，本机素材块上的尺寸与名字（本地格）不跟着出去。
   * 这里会出什么错：把 chat 面的段名（`text` / `image_url`）原样发出去，端点回 400 说
   * `input[0].content[0].type` 不认识，而本仓看不出是段名没换。
   */
  private formatContent(message: AgentNS.Message): unknown {
    const content = message.content;
    if (content === undefined) return "";
    if (typeof content === "string") return content;

    return content.map((section) => {
      if (section.type === "text") return { type: "input_text", text: section.text };
      if (section.type === "image_url")
        return { type: "input_image", image_url: section.image_url.url };
      if (section.type === "image") return this.wireImage(section);
      return {
        type: "input_file",
        ...(section.file_id === undefined ? {} : { file_id: section.file_id }),
        ...(section.file_data === undefined ? {} : { file_data: section.file_data }),
        ...(section.filename === undefined ? {} : { filename: section.filename }),
      };
    });
  }

  /** 一份本机素材块 → 这一面的两种段名（`file_id` 优先，不然就是 base64 的 data URL） */
  private wireImage(block: AgentNS.AssetImageSection): Record<string, unknown> {
    const asset = this.wireAsset(block);
    if ("fileId" in asset) return { type: "input_file", file_id: asset.fileId };
    return { type: "input_image", image_url: asset.url };
  }

  /** 工具声明是扁的：`{type, name, description, parameters, strict}`，不是 chat 面那个 `function` 包一层 */
  private formatTools(tools: readonly AgentNS.ToolDefine[]): unknown[] {
    return tools.map((tool) => ({
      type: "function",
      name: tool.function.name,
      description: tool.function.description,
      parameters: tool.function.parameters,
      strict: true,
    }));
  }

  /**
   * 事件流 → 中性增量。
   *
   * `output_index` 数的是整份 `output`（思考条目也占一位），而增量是按「第几个调用」归位的
   * （`applyChunk` 用 `index` 当数组下标）：直接把它发下去，前面有一个 reasoning 条目就会在
   * `tool_calls` 里留一个空洞 —— 落库时空洞变成 `null`，读回来 `null.type` 当场抛。
   * 所以这里现折一张表，把 `output_index` 译成稠密的「第几个调用」。旧版直接发 `output_index`
   * （`ResponsesModel.ts:96-118`），那一处只在「首条 output 就是函数调用」时不显形。
   *
   * `[DONE]` 是 chat 面那一行的收尾；有的网关给两个面都补一行，这里认出就收尾（没有它也不影响：
   * 流关掉时 `eventsFrom` 自己结束）。
   */
  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta> {
    const slots = new Map<number, number>();
    for await (const raw of stream) {
      const data = (raw as { readonly data?: unknown }).data;
      if (typeof data !== "string") continue;
      if (data === "[DONE]") return;
      const delta = readDelta(data, slots);
      if (delta !== undefined) yield delta;
    }
  }
}

/**
 * 一个事件 → 一片增量。这一族的事件名就是内容（`type`）：认不出的那些是「内容分段的增删、工具
 * 搜索、音频」一类，本仓不用，跳过不算丢东西 —— 正文已经从 delta 那些事件里拿全了
 * （旧版 `ResponsesModel.ts:126-131`）。
 */
function readDelta(payload: string, slots: Map<number, number>): AgentNS.Delta | undefined {
  let event: WireEvent;
  try {
    event = JSON.parse(payload) as WireEvent;
  } catch (cause) {
    throw new AgentError("stream-failed", `读不出流里的这一片：${describe(cause)}`, { cause });
  }

  switch (event.type) {
    case "response.output_item.added": {
      const item = event.item;
      if (item?.type !== "function_call") return undefined;
      // 名字与 `call_id` 只在这一条事件里出现一次；参数随后是流式的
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
      // 凭证只认 `done` 那一份：`added` 时它还在长（旧版实测 2124 → 2936 字节）
      if (item?.type !== "reasoning" || item.encrypted_content === null) return undefined;
      if (item.encrypted_content === undefined) return undefined;
      return { reasoning: { receipts: [item as unknown as AgentNS.ReasoningReceipt] } };
    }

    case "response.completed":
    case "response.incomplete": {
      const response = event.response;
      if (response === undefined) return undefined;
      const delta: AgentNS.Delta = { finish_reason: finishReasonOf(response) };
      if (response.usage !== undefined) delta.usage = usageOf(response.usage);
      return delta;
    }

    case "response.failed": {
      const message = event.response?.error?.message ?? "服务方没有说为什么";
      throw new AgentError("stream-failed", `端点说这一次没成：${message}`);
    }

    default:
      return undefined;
  }
}

/** 一个 `output_index` → 稠密的第几个调用：同一个位置永远译成同一个下标 */
function slotOf(slots: Map<number, number>, outputIndex: number | undefined): number {
  // 没有 `output_index` 的事件只能是这一趟的第一个调用：它带不出别的身份
  const key = outputIndex ?? 0;
  const known = slots.get(key);
  if (known !== undefined) return known;
  const slot = slots.size;
  slots.set(key, slot);
  return slot;
}

/** 这一面的用量：合计三项换个名字，细分的两项也在不同的位置（旧版 `ResponsesModel.ts:277-301`） */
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

/**
 * 这一族的结束原因在 `response.status` 与 `incomplete_details.reason` 上；认不出就报错 ——
 * 猜一个 `stop` 出去，用户看到的是「它答完了」，而模型其实是被截断的（旧版 `ResponsesModel.ts:303-321`）。
 */
function finishReasonOf(response: {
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
          `认不出 incomplete_details.reason「${response.incomplete_details?.reason ?? "none"}」`,
        );
    }
  }

  throw new AgentError("stream-failed", `认不出回话里的 status「${response.status ?? "none"}」`);
}

/**
 * 一条消息的纯文字部分：这一面的 assistant 正文只有一个字符串位，没有段数组那一种写法。
 * 段与段之间接一个换行，与旧版 `ResponsesModel.ts:255-265` 同一份。
 */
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
