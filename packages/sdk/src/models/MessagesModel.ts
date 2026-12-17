/**
 * messages 这一族（Anthropic 的形状，`anthropic-messages`）。
 *
 * 与另两族的骨架差异（旧版 `models/MessagesModel.ts` 的文件头是同一份说明，那一版的实现就在
 * `MessagesModel.ts` / `dialects.ts:94-104` 两处）：
 * - 角色只有 user / assistant 两种，system 不是一条消息，而是请求体顶层的一个字符串；
 * - 工具结果不是一种角色，而是塞在 **user 消息里**的 `tool_result` 块 —— 连续的几条合成一条 user；
 * - 思考是一块 `thinking` 内容块，带一个 `signature`。这一族存在的理由就是那个签名：它必须**原样**
 *   回传，否则服务方拒绝续跑。所以凭证在这里是「整块 thinking（正文 + 签名）」，而不是一串独立字节；
 * - 用量分两处报：`message_start` 给输入、`message_delta` 给输出；缓存细分在
 *   `cache_read_input_tokens` / `cache_creation_input_tokens` 上；
 * - 结束原因叫 `stop_reason`（`end_turn` / `max_tokens` / `tool_use` / `refusal`）。
 *
 * 这一族不发任何服务端状态，也不发服务端工具：每次请求都从本仓手里的历史重算。
 *
 * HTTP 与 SSE 都走 `EndpointModel` 那一层（旧版用的是 `@anthropic-ai/sdk` 之外的裸 `fetch`，
 * `MessagesModel.ts:88-113`）：本仓不加依赖，所以这里与 `ResponsesModel` 同一个做法 ——
 * 拼体、发、解流三步，解析与发送分开才测得动。
 */
import {
  AgentError,
  AgentNS,
  type ChatParams,
  type ChatRequest,
  type ReasoningLevel,
} from "@ai-zen/agents-core";

import { describe } from "../app/document.js";
import { EndpointModel } from "./EndpointModel.js";

/**
 * 版本头：这一面的请求必带，缺了它 anthropic 系的端点回 400（旧版 `MessagesModel.ts:98-104` 写死同一个值）。
 * 那一族把它放在头里而不是请求体里，所以它是这一层唯一一处「协议版本」。
 */
const ANTHROPIC_VERSION = "2023-06-01";

/**
 * 没写上限时的那条线：这一族的 `max_tokens` 是必填，没有「不设上限」的写法
 *（旧版 `MessagesModel.ts:74` 的 `?? 4096`）。它只在会话行与模型行都没写 `maxOutputTokens` 时生效。
 */
const DEFAULT_MAX_OUTPUT_TOKENS = 4096;

/** 端点回来的一个流事件：只认这一趟用得上的那几格 */
interface WireEvent {
  type?: string;
  /** 这一块在内容块序列里的位置（思考与正文也占位，所以它不是「第几个调用」） */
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

/**
 * 这一族的用量信封。输入与输出分散在两条事件里，所以两份读数各带一半
 *（旧版 `MessagesModel.ts:283-292` 的 `MessageUsage` 是同一份）。
 */
interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  output_tokens_details?: { thinking_tokens?: number };
}

/** 一个内容块在流里的进度：思考块要留住明文与签名（两者一起才是凭证） */
interface BlockState {
  readonly type: string;
  thinking: string;
  signature: string;
}

export class MessagesModel extends EndpointModel {
  protected readonly facePath = "/messages";
  /**
   * `formatMessages` 把所有 system 提到请求体顶层一个字符串（多条两个换行接起来），`messages` 里只有
   * user / assistant —— 这是那一族的形状，不是我们选的；历史中途那一条 system 的位置因此保不住。
   */
  readonly systemMessages = "hoisted-to-top";

  /**
   * 这一面的鉴权头与另两面不同：不是 `Authorization: Bearer`，而是 `x-api-key` 加一个版本头
   *（旧版 `MessagesModel.ts:96-104`：只发 `x-api-key` 与 `anthropic-version`，那一次裸 `fetch` 里没有
   * `Authorization`）。基础层拼的那一条在这里去掉：同一把钥匙发两处时，认 OAuth 那条头名的端点会拿它
   * 去当令牌校验，把本来能过的那次请求回成 401。
   *
   * 用户写在 `endpoints[].headers` 里的同名键仍然赢：`authorization` 只在它等于基础层拼的那一份时
   * 才删（他显式设的值一个字节都不动），其余两格只在缺的时候补。
   * 这里会出什么错：只发 `Authorization` 时，真正的 anthropic 端点回 401「missing x-api-key」；
   * 反过来把用户写的 `authorization` 也删掉，只读 Bearer 的网关一个字节都拿不到。
   */
  protected override wireHeaders(): Record<string, string> {
    const headers = super.wireHeaders();
    if (headers["authorization"] === `Bearer ${this.apiKey}`) delete headers["authorization"];
    if (headers["x-api-key"] === undefined) headers["x-api-key"] = this.apiKey;
    if (headers["anthropic-version"] === undefined)
      headers["anthropic-version"] = ANTHROPIC_VERSION;
    return headers;
  }

  /**
   * 请求体：`system` 在顶层、`messages` 只有 user / assistant、工具是 `input_schema` 那一套，
   * `max_tokens` 必填（见 `formatParams`）。
   *
   * 一把工具都没有时不带 `tools` 这一格：这一族虽然收空数组，但少了它请求体与前一次逐字节相同
   *（前缀缓存按前缀命中的前提；旧版在这里给 `undefined`，序列化之后同样是去掉）。
   */
  protected formatBody(request: ChatRequest, stream = true): unknown {
    const { system, messages } = this.formatMessages(request.messages);
    return {
      ...this.formatParams(request.params),
      // 出网名，不是配置 id（见 `EndpointModel.wireName`）
      model: this.wireName,
      ...(system === undefined ? {} : { system }),
      messages,
      ...(request.tools.length === 0 ? {} : { tools: this.formatTools(request.tools) }),
      // 非流式那一趟（`EndpointModel.complete`）不带这一格：带上它端点回的是一条 SSE
      ...(stream ? { stream: true } : {}),
    };
  }

  /**
   * 非流式那一份的正文：`content[]` 里 `type === "text"` 的段按顺序相连
   *（流式那一趟的同一件事是 `content_block_delta` 的 `text_delta`）。
   */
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

  /**
   * 参数 → 这一面认的那几个键。
   *
   * `max_tokens` 是三处里最深的那一处：会话行上的 `maxOutputTokens` 压过模型行上的同一格，两处都没有
   * 才用 {@link DEFAULT_MAX_OUTPUT_TOKENS} —— 这一格不许缺席，缺了端点直接回 400。
   * 另外三格（档位、温度、停止词）只在配置里写了的时候出现，键名各按这一面：`stop` → `stop_sequences`。
   *
   * 旧版这一族只摆了 `max_tokens` 与档位（`MessagesModel.ts:71-82`），温度与停止词被静默丢掉：
   * 配置里在一条 claude 那一行写 `defaultParams.temperature` 时，旧版请求体里没有它。这一版摆上了，
   * 差别是取值范围 —— 这一面只收 0–1，配置里写 1.5 会被端点回 400（旧版什么都不发，什么错也没有）。
   */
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

  /**
   * 一个档位 → 这一面对思考的写法。
   *
   * 档位不是一个字符串，也不是 `reasoning_effort`：这一面写成 `output_config.effort`，`off` 另有一个
   * 开关写法（旧版 `MessagesModel.ts:246-250`）。旧版这一格是方言的覆盖点，理由是 claude 不认
   * `thinking.type = "enabled"`（它要 `adaptive`），而网关后面的其余几家三种写法都收，取那个到处都通的。
   * 这里不另设方言类：本仓今天只有这一种写法，多一层空子类说不出它与别家哪里不同。
   * 这里会出什么错：把 `reasoning_effort` 原样发出去，这一面认不出那一格，思考档位静默失效。
   */
  protected formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    if (level === "off") return { thinking: { type: "disabled" } };
    return { output_config: { effort: level } };
  }

  /**
   * 中性消息 → `system` 与 `messages`。
   *
   * 三个转换点（旧版 `MessagesModel.ts:201-259` 同一份）：
   * - system 提到顶层的字符串，多条之间接两个换行；
   * - 工具结果改成 user 消息里的 `tool_result` 块，连续的几条合成一条 user；
   * - assistant 的凭证排在正文与工具调用之前 —— 这一面要求 `thinking` 块在内容块序列的最前面。
   *
   * 凭证只回传本模型产出的那些（`message.modelId === this.id`）：交给别的模型会被直接拒，
   * 与 Responses 面那条限制同一个来路。
   */
  protected formatMessages(messages: readonly AgentNS.Message[]): {
    system?: string;
    messages: unknown[];
  } {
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
          // 老的 `function` 角色（已废弃的调用形状）在这一族没有对应位置，只能当工具结果
          const block = {
            type: "tool_result",
            tool_use_id: message.tool_call_id ?? message.name ?? "function",
            content: this.formatContent(message),
          };
          const last = formatted.at(-1);
          // 连续的几条工具结果合成一条 user 消息：这一面里它们是同一批内容块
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

          // 思考块带着它的 `signature` 原样回传：这一族要求「原文 + 签名」一起、且排在最前面
          if (message.modelId === this.id) content.push(...(message.reasoning?.receipts ?? []));

          const text = plainTextOf(message);
          if (text !== undefined) content.push({ type: "text", text });

          for (const call of message.tool_calls ?? []) {
            if (call.function === undefined) continue;
            content.push({
              type: "tool_use",
              id: call.id ?? "",
              name: call.function.name ?? "",
              // 这一面的工具参数是一个对象，不是 chat 面那串 JSON 文本
              input: parseArguments(call.function.arguments),
            });
          }

          // 一条什么都没有的 assistant 消息不发：这一面不许空内容块序列
          if (content.length > 0) formatted.push({ role: "assistant", content });
          break;
        }

        default: {
          // user 与认不出的角色（`unknown`）都落在这一支：这一族只有两个角色位，别的没有容器可装
          formatted.push({ role: "user", content: this.formatContent(message) });
          break;
        }
      }
    }

    // 这一面要求内容以 user 打头：历史被掐掉头部之后可能剩下一条 assistant，补一条空 user 顶上
    //（旧版 `MessagesModel.ts:254-256` 补的是同一块空正文）
    if (formatted[0]?.role === "assistant") {
      formatted.unshift({ role: "user", content: [{ type: "text", text: "" }] });
    }

    return {
      ...(system.length === 0 ? {} : { system: system.join("\n\n") }),
      messages: formatted,
    };
  }

  /**
   * 一条消息的正文 → 这一面的内容块：字符串原样（这一族收 `content: "..."` 那种写法），
   * 段数组逐段按这一面的段名重写。每一段都是现摆的新对象：本机素材块上的尺寸与名字（本地格）
   * 不跟着出去。
   * 这里会出什么错：把 chat 面的段名（`image_url`）原样发出去，端点回 400 说内容块类型不认识。
   */
  protected formatContent(message: AgentNS.Message): unknown {
    const content = message.content;
    if (content === undefined) return "";
    if (typeof content === "string") return content;
    return content.map((section) => this.wireSection(section));
  }

  /** 一段内容 → 这一面的一个内容块（四种段各自有去处，见 {@link wireSection} 的几个分支） */
  private wireSection(section: AgentNS.MessageContentSection): Record<string, unknown> {
    if (section.type === "text") return { type: "text", text: section.text };
    if (section.type === "image_url") {
      const source = imageSource(section.image_url.url);
      // 认不出的地址（既不是 http(s) 也不是 data URL）换成一句话：静默丢掉这一段时，模型看不见
      // 那张图却照常作答，读起来像它看过（旧版 `MessagesModel.ts:283-286` 同一处置）
      return source === undefined
        ? { type: "text", text: `[image: ${section.image_url.url.slice(0, 80)}]` }
        : { type: "image", source };
    }
    if (section.type === "image") return this.wireAssetImage(section);
    return this.wireFile(section);
  }

  /**
   * 本机素材块 → 这一面的图片源：只有 base64 一种给法。
   *
   * `EndpointModel.wireAsset` 那一格在这里用不上：它的第一条判据是「这一台端点上有没有 `file_id`」，
   * 而这一面的图片源没有 `file_id` 那种写法（`source.file` 要有 beta 头，本仓一个 beta 头都不发），
   * 所以字节从这里现取。
   * 这里会出什么错：字节不在就报出去（`asset-unsupported`），不静默跳过这一段 —— 跳过之后模型
   * 看不见那张图却照常作答。
   */
  private wireAssetImage(block: AgentNS.AssetImageSection): Record<string, unknown> {
    const content = this.assets?.contentOf(block.assetId);
    if (content === undefined) {
      throw new AgentError(
        "asset-unsupported",
        `发不出图片「${block.assetId}」：它的字节没有装进来`,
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

  /**
   * `file` 段 → 这一面的文件块。内联字节的那种（`file_data` 是 data URL）折成 `document` 的 base64 源，
   * 带 `title`；只有 `file_id` 的那种发不出去，换成一句话
   *（旧版 `MessagesModel.ts:288-306` 的同一张表：`source.file` 那一支要有 beta 头，旧版也换成了话）。
   * 这里会出什么错：把 `file_id` 硬塞进 `source` 里，端点回 400 说这个源类型要 beta 头。
   */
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

  /** 工具声明：这一面是扁的 `{name, description, input_schema}`，没有 chat 面那个 `function` 包一层 */
  private formatTools(tools: readonly AgentNS.ToolDefine[]): unknown[] {
    return tools.map((tool) => ({
      name: tool.function.name,
      description: tool.function.description,
      input_schema: tool.function.parameters,
    }));
  }

  /**
   * 事件流 → 中性增量。
   *
   * 三处与另两面不同，都在这一个循环里：
   * - 用量分两条事件报（输入在头、输出在尾）。内核那一边对 `usage` 是**整格覆盖**
   *  （`packages/core/src/applyChunk.ts:186`），所以每交出去一片都必须是累计后的完整快照 ——
   *   照旧版那样两处各报一半（`MessagesModel.ts:112-120` / `:171-180`）的话，后一片会把
   *   输入那几格擦成 0，用量阈值与交接那条软线再也数不出提示词有多大；
   * - 思考块的签名在 `signature_delta` 里一片一段地来，块结束时与明文一起作为**一项凭证**交回；
   * - 工具参数是 `input_json_delta` 一片一段。它的 `index` 是内容块序号（思考与正文也占位），
   *   而增量按「第几个调用」归位（`applyChunk` 拿 `index` 当数组下标）：直接发下去，前面有一个思考块
   *   就会在 `tool_calls` 里留一个空洞，落库之后读回来是 `null`。这里现折一张稠密表。
   *
   * `[DONE]` 是 chat 面那一行的收尾，有的网关给三个面都补一行，这里认出就收尾。
   */
  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta> {
    const blocks = new Map<number, BlockState>();
    const slots = new Map<number, number>();
    const usage: WireUsage = {};

    for await (const raw of stream) {
      const data = (raw as { readonly data?: unknown }).data;
      if (typeof data !== "string") continue;
      if (data === "[DONE]") return;
      const event = readEvent(data);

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
          // 名字与 id 只在这一条事件里出现一次；参数随后是流式的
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
            // 明文照发（界面要显示），块结束时与签名一起再交一次凭证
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
          // 思考块带签名时整块作为凭证交回：这一族要求「原文 + 签名」一起、原样回传；
          // 没有签名的那一块（只有明文的思考）不回传，它回传了也不被接受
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
            delta.finish_reason = finishReasonOf(stopReason);
          }
          if (Object.keys(delta).length > 0) yield delta;
          break;
        }

        case "error": {
          const message = event.error?.message ?? "服务方没有说为什么";
          throw new AgentError("stream-failed", `流里报了错：${message}`);
        }

        default:
          // `ping` / `message_stop` 与内容块的增删通知对内核没有信息，跳过
          break;
      }
    }
  }
}

/**
 * 一行 `data:` 载荷 → 一个事件。这一面的事件名也在 JSON 的 `type` 上（`event:` 行与它同一个值），
 * 所以只读载荷那一半。
 */
function readEvent(payload: string): WireEvent {
  try {
    return JSON.parse(payload) as WireEvent;
  } catch (cause) {
    throw new AgentError("stream-failed", `读不出流里的这一片：${describe(cause)}`, { cause });
  }
}

/**
 * 一份用量信封装进累计那一份：只在对面真的给了这一格时才盖（缺不是零）。
 *
 * 输出那一格是累计值（`message_delta` 给的是「到此刻一共出了多少」），所以后到的那一份直接盖掉
 * 前一份，不相加 —— 相加会把 `message_start` 那个占位数（通常是 1 或 2）也算进去。
 */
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

/**
 * 累计那一份 → 内核的用量。一项都没给时交回 `undefined`（这一片不带用量，而不是带一份全零的）：
 * 三项合计按输入加输出算，这一族没有合计那一格。
 * 缓存写入在两处出现（合计与 5 分钟 / 1 小时两档），内核只留合计，所以两处都认、取那个有值的
 *（旧版 `MessagesModel.ts:266-280` 同一份）。
 */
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

/** 一个内容块序号 → 稠密的「第几个工具调用」：同一个块永远译成同一个下标 */
function slotOf(slots: Map<number, number>, index: number): number {
  const known = slots.get(index);
  if (known !== undefined) return known;
  const slot = slots.size;
  slots.set(index, slot);
  return slot;
}

/**
 * 这一面的结束原因 → 内核那六格（旧版 `MessagesModel.ts:308-321` 同一张表）。
 * 认不出的不猜：猜一个 `stop` 出去，客户端按「它答完了」收场，而模型其实是被截断的。
 */
function finishReasonOf(reason: string): AgentNS.FinishReason {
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
      throw new AgentError("stream-failed", `认不出 stop_reason「${reason}」`);
  }
}

/** 一条消息的纯文字部分：段与段之间接一个换行（旧版 `MessagesModel.ts:262-272` 同一份） */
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

/**
 * 一个图片地址 → 这一面的图片源：http(s) 地址走 `url`，data URL 走 `base64`
 *（旧版 `MessagesModel.ts:324-336` 同一份）。认不出时交回 `undefined`，由调用方换成一句话。
 */
function imageSource(url: string): Record<string, unknown> | undefined {
  if (/^https?:/i.test(url)) return { type: "url", url };
  const parsed = parseDataUrl(url);
  if (parsed === undefined) return undefined;
  return { type: "base64", media_type: parsed.mediaType, data: parsed.data };
}

/** `data:<mime>;base64,<字节>` → 两格；不是这个形状给 `undefined` */
function parseDataUrl(url: string): { mediaType: string; data: string } | undefined {
  const match = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/s.exec(url);
  if (match === null) return undefined;
  return { mediaType: match[1]!, data: match[2]! };
}

/**
 * 工具参数：这一面要的是对象，不是一个 JSON 字符串（旧版 `MessagesModel.ts:344-352` 同一份）。
 * 参数串解析不出来时给一个空对象：历史里存着一段半截 JSON 时，一条拿不到参数的调用远好于
 * 整次请求发不出去。
 */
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
