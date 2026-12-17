/**
 * 三个请求面共用的那一层：端点、钥匙、请求头、素材、错误信封、SSE 传输。
 *
 * chat-completions 面、responses 面与 messages 面在信封（`messages` / `input` / `messages` + 顶层
 * `system`）、路径、工具形状、流事件上各不相同，但在「打到哪个地址、带哪些头、一份素材怎么出网、端点回
 * 一句错时怎么读」上完全一样：旧版那一份共用在 `runtime/createModel.ts:135-170`（`headersOf` /
 * `clientFor` 造一次，chat / responses / messages 三个族拿的是同一个客户端与同一份头）。
 *
 * 这一层只放共用的那几格，三个面各写自己的 `formatBody` / `formatStream`：信封不同不是字段改名，
 * 是骨架不同（`packages/core/src/Model.ts` 的文件头写着为什么信封不进基类）。
 */
import {
  AgentError,
  AgentNS,
  Model,
  type ChatRequest,
  type ModelDeclaration,
} from "@ai-zen/agents-core";

import {
  type EventSourceMessage,
  type FetchEventSourceInit,
} from "@ai-zen/node-fetch-event-source";

import { eventsFrom } from "./eventStream.js";
import { wireHeadersOf } from "./wireHeaders.js";
import { describe } from "../app/document.js";
import { globalFetch, type Fetch } from "../app/ports.js";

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

export interface EndpointModelOptions {
  /**
   * 配置里那条模型的 id（`config.models` 的 id）。凭证回传按它判归属（`message.modelId === this.id`），
   * 内核写进 `Message.modelId` 的也是它 —— 两条配置 id 不同、出网名相同的模型，是本仓唯一分得开的依据。
   */
  readonly id: string;
  /** 发给端点的模型名（配置里的 `modelName`）：请求体里那个 `model` 字段用它 */
  readonly wireName: string;
  readonly declaration: ModelDeclaration;
  /** 端点根地址，形如 `http://host:port/v1`；这一面自己的路径由族拼上（`facePath`） */
  readonly baseUrl: string;
  readonly apiKey: string;
  /** 这一台模型在配置里的端点 id：`file_id` 是端点维度的资源，查那一张表要用它 */
  readonly endpointId?: string;
  /**
   * 端点那一级要带的头：用户写在 `endpoints[].headers` 里的那几格。
   *
   * 盖在最上面（旧版 `createModel.ts:135-145` 的 `headersOf`，`...endpoint.headers` 在最后一行）：
   * 同名的键以这里为准，包括 `authorization` 那一格 —— 那是用户显式设的值。
   */
  readonly headers?: Readonly<Record<string, string>>;
  /** 端点声明「这一段上下文的标识放进哪个头」；没写就一个字节都不多带 */
  readonly providerSessionHeader?: string;
  /**
   * 那个头里填的值：一段会话一串，同一段会话的每一次请求都是它（旧版 `createModel.ts:160-167`）。
   * 没有会话的两条路（一次性会话、自己绑了模型的子代理）由 `resolveModel` 现造一串。
   */
  readonly providerSessionId?: string;
  /** 图片块怎么变成出网形状；不传就是这一台模型发不出图 */
  readonly assets?: ModelAssetSource;
  /**
   * 出网那一格（`AppDeps.fetch`）：`resolveModel` 造模型时把根上那一份交进来。
   * 不交就是进程里那个 `fetch` —— 直接造模型的调用方（自验脚本）用它。
   */
  readonly fetch?: Fetch;
}

/**
 * 一条 `role: "system"` 消息在这一面的信封里落在哪儿。
 *
 * 这是一格**事实**，不是开关：三个面各自的 `formatMessages` 怎么摆已经定了，这里只是照实说出来。
 * 说得出来的用处只有一个 —— 历史中途追加一条 system 时（`session.create` / `session.resume` 的
 * `systemPrompt`），位置保不住的那一面收不得。
 *
 * - `"in-place"`：这一面有一条 system 的消息位，按历史那个次序摆（chat 面的 `role: "system"`、
 *   responses 面的 `{ role: "system" }` 条目）；
 * - `"hoisted-to-top"`：这一族把 system 提到请求体顶层的字符串（messages 面：那一族 `messages` 里
 *   只容 user / assistant，多条 system 用两个换行接起来）—— 位置因此保不住。
 */
export type SystemMessagePlacement = "in-place" | "hoisted-to-top";

/**
 * 一份素材此刻出网的两种可能：这一台端点上已经有 `file_id`，或者现拼一段 base64。
 *
 * 交给族的那一层只认这两格，三个面各自往自己的段名上摆（chat 的 `file` / `image_url`、responses
 * 的 `input_file` / `input_image`、messages 的 `source` 那一种）。
 */
export type WireAsset =
  { readonly fileId: string } | { readonly url: string; readonly mimeType: string };

export abstract class EndpointModel extends Model<FetchEventSourceInit> {
  readonly id: string;
  readonly declaration: ModelDeclaration;
  /**
   * 出网名：请求体里 `model` 那一格。与 `id` 分开，是因为两件事在配置里本来就是两格
   *（`config/models.ts` 的 `modelName` 缺了才退回 id），而凭证的归属只认 `id`：
   * 两条配置 id 不同、`modelName` 相同的模型（`vslice` 第十段那一对）之间，合并成一格之后
   * 旧模型的凭证会被当成自己的发出去。
   */
  protected readonly wireName: string;
  readonly endpointId: string | undefined;
  /** 这一族的路径（`/chat/completions` / `/responses` / `/messages`），由 `post` 拼在 `baseUrl` 后面 */
  protected abstract readonly facePath: string;
  /**
   * 这一面把 `role: "system"` 的消息摆在哪儿：原处，还是提到请求体顶层。
   *
   * 抽象、没有默认值：新来一面就得表态，而「不提走」这件事只有那一面的摆法说得准
   *（chat 与 responses 的 `formatMessages` 各自把 system 摆在原位，messages 面提到顶层）。
   */
  abstract readonly systemMessages: SystemMessagePlacement;
  private readonly baseUrl: string;
  /**
   * 钥匙本身：`authorization` 那一条由 {@link wireHeaders} 拼，而 messages 面还要按另一个头名再放一次
   *（`MessagesModel.wireHeaders`：那一面的鉴权头是 `x-api-key`），所以这一格给子类看得见。
   */
  protected readonly apiKey: string;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly providerSessionHeader: string | undefined;
  private readonly providerSessionId: string | undefined;
  protected readonly assets: ModelAssetSource | undefined;
  /** 出网那一格（{@link EndpointModelOptions.fetch}）：两趟请求都从这里发 */
  private readonly fetch: Fetch;

  constructor(options: EndpointModelOptions) {
    super();
    this.id = options.id;
    this.wireName = options.wireName;
    this.declaration = options.declaration;
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.endpointId = options.endpointId;
    this.headers = options.headers ?? {};
    this.providerSessionHeader = options.providerSessionHeader;
    this.providerSessionId = options.providerSessionId;
    this.assets = options.assets;
    this.fetch = options.fetch ?? globalFetch;
  }

  /**
   * 请求体。`stream` 为假时不带流式那几格（{@link complete} 那一趟）；各面都从自己那一份
   * `bodyOf(request, stream)` 出，非流式与流式因此只有一份信封。
   */
  protected abstract formatBody(request: ChatRequest, stream?: boolean): unknown;

  /**
   * 出网那几个头：自带的两格、会话标识那一条、用户写在端点上的那几格。
   *
   * 拼法不在这里（`models/wireHeaders.ts` 的 `wireHeadersOf`）：图片那条一问一答的路同样要这几格，
   * 而它手上没有模型实例。次序（用户那几格最后、同名时它们赢）与「会话标识缺一个就不带那一条」
   * 这两条判据因此在两处路上逐字相同 —— 旧版也是同一份（`createModel.ts:135-145`、`:160-167`）。
   * 这一处只负责把手上那几格交过去，`messages` 面再在这份结果上改它自己的鉴权头
   * （`MessagesModel.wireHeaders`）。
   */
  protected wireHeaders(): Record<string, string> {
    return wireHeadersOf({
      apiKey: this.apiKey,
      headers: this.headers,
      ...(this.providerSessionHeader === undefined
        ? {}
        : { providerSessionHeader: this.providerSessionHeader }),
      ...(this.providerSessionId === undefined
        ? {}
        : { providerSessionId: this.providerSessionId }),
    });
  }

  /**
   * 一份素材块背后那份字节此刻怎么发：查得到 `file_id` 就发它，查不到就把字节拼成 base64。
   * 这一拍只查表，不传也不补传：结论是**产生 assetId 那一步**写的（`Assets.put`），支持 Files API 的
   * 端点同样收 base64，所以这一步永远有解、也不需要多一条分支。
   * 这里会出什么错：字节不在就静默跳过这一块，模型看不见那张图却照常作答，读起来像它看过。
   */
  protected wireAsset(block: AgentNS.AssetImageSection): WireAsset {
    if (this.endpointId !== undefined) {
      const fileId = this.assets?.fileIdOf(block.assetId, this.endpointId);
      if (fileId !== undefined) return { fileId };
    }
    const content = this.assets?.contentOf(block.assetId);
    if (content === undefined) {
      throw new AgentError(
        "asset-unsupported",
        `发不出图片「${block.assetId}」：它的字节没有装进来`,
      );
    }
    const mime = block.mimeType ?? content.mimeType;
    return {
      url: `data:${mime};base64,${Buffer.from(content.bytes).toString("base64")}`,
      mimeType: mime,
    };
  }

  /**
   * 把请求体发到这一面自己的路径上，交回一条按事件切好的 SSE。
   *
   * 传输层失败（连不上、DNS、连接被掐）与「端点回了一个错状态」是两件事，但调用方只关心
   * 「这一次请求没成」：两者都折成 `request-failed`，句子带上端点与原因（`eventStream.ts`）。
   * 这里会出什么错：不折的话抛上来的是 `TypeError`，落到线上变成 `internal`——
   * 客户端分不出「端点不可达」与「宿主自己的 bug」。
   */
  protected async post(
    body: unknown,
    init?: FetchEventSourceInit,
  ): Promise<AsyncIterable<EventSourceMessage>> {
    // `init` 原样展开：取消信号、头到手那一拍的回调、库自带的 `openWhenHidden` / `fetch` 都在里面，
    // 一格不拆、一格不丢。这一层只补它自己该补的三格（方法、头、请求体）
    return eventsFrom(`${this.baseUrl}${this.facePath}`, {
      ...init,
      // 流式这一趟也从根上那一格发：`init` 里那一格是库自己的缺省（全局 `fetch`），
      // 不盖过来的话出网就有两条路，而换一个出网只换得动其中一条
      fetch: this.fetch,
      method: "POST",
      headers: this.wireHeaders(),
      body: JSON.stringify(body),
    });
  }

  /**
   * 一次不流式、不带工具的请求：问一句、答一句，正文交回字符串。
   *
   * 这是「辅助小请求」走的那一趟：给一段会话起名字（`session/title.ts`）只要模型说一句话，
   * 不要流、不要工具、也不要一整趟执行体（队列、轮次、钩子都只为会话准备）。旧版同一件事是
   * `reference/agents/packages/sdk/src/runtime/completeOnce.ts`：一次 `chat.completions.create`、
   * 不带 `stream`、不带 `tools`、取 `choices[0].message.content`。
   *
   * 请求体与非流式响应体的读法各族不同，走 `formatBody(request, false)` 与各族的
   * {@link textOfComplete}；传输只有这一处（与流式那一趟同一份头、同一份错误句子）。
   * 这里会出什么错：请求体里留着 `stream` 那一格（端点回一条 SSE，这一趟按整份 JSON 读，
   * 正文永远是空的），或者带着 `tools`（模型有机会回一个工具调用，而这一趟没有人接它）。
   */
  async complete(request: ChatRequest, signal?: AbortSignal): Promise<string> {
    let response: Response;
    try {
      response = await this.fetch(`${this.baseUrl}${this.facePath}`, {
        method: "POST",
        headers: this.wireHeaders(),
        body: JSON.stringify(this.formatBody(request, false)),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (cause) {
      // 连不上、被掐断、被中止：与流式那一趟同一句成品句子（宿主的线上只有那几类码）
      throw this.formatError(cause, "request-failed");
    }

    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text) as unknown;
    } catch (cause) {
      // 状态不对时正文可能根本不是 JSON（网关的 HTML 错误页），先看状态再报解析失败
      if (!response.ok)
        throw new AgentError("request-failed", statusSentence(response.status, text));
      throw new AgentError("request-failed", `读不出端点的回话：${describe(cause)}`, {
        cause,
      });
    }
    // 端点自己那句话通常已经说清是哪个参数不对，压成一行带出来比只报状态码有用
    if (!response.ok) throw new AgentError("request-failed", statusSentence(response.status, text));
    return this.textOfComplete(payload);
  }

  /**
   * 非流式那一份响应里的正文。
   *
   * 三个面各写一份：chat 面是 `choices[0].message.content`，responses 面是 `output[]` 里的
   * `output_text`，messages 面是 `content[]` 里的 `text` —— 非流式的信封与流式那些事件不是同一张形状，
   * 拿去给 `formatStream` 读只会得到一段空正文（它按 `data:` 行切，而这里是一整份 JSON）。
   */
  protected abstract textOfComplete(payload: unknown): string;

  /**
   * 这一面的错误信封：`{ error: { message } }`，传输层的库还会把状态码挂在 `status` 上。
   * 认不出信封时退回原错误的句子 —— 客户端至少看到一句能读的话，而不是一个空字符串。
   *
   * 三个面同一个信封（旧版 `ChatCompletionsModel.ts:317-326` 与 `ResponsesModel.ts:323-333` 是同一段）。
   * 一个调用点是 {@link complete} 的传输失败（连不上、被掐断、被中止）：流式那一路的错误由
   * `eventStream.ts` 折成成品句子，走不到这里；而 `Model` 把这一格列成抽象方法 —— 三个面的实现
   * 又逐字相同，所以只在这一层写一遍，而不是在每一边各写一遍。
   */
  protected formatError(error: unknown, code: "request-failed"): AgentError {
    if (error instanceof AgentError) return error;
    const wire = error as { status?: number; message?: string; error?: { message?: string } };
    const message = wire?.error?.message ?? wire?.message ?? String(error);
    const status = typeof wire?.status === "number" ? `HTTP ${wire.status}: ` : "";
    // 只把「哪一件事没成」用中文说在前面：后面那截是传输层的库或端点自己给的原话
    return new AgentError(code, `请求没发成：${status}${message}`, { cause: error });
  }
}

/**
 * 这一台模型会不会把一条 `role: "system"` 的消息从它那个位置提走（{@link EndpointModel.systemMessages}）。
 *
 * 只在 sdk 这一层判：内核的 `ResolvedModel.model` 是 core 的 `Model`，那一层不认信封怎么摆；
 * 认得出的只有本仓那几个面（`EndpointModel` 的子类），所以是 `instanceof` 这一次。
 * 认不出的 `Model` 实现（sdk 之外造的替身）说不上来，这里给 `false` —— 它没有把 system 提走的
 * 那一格实现，也就按原样发；真撞上某一家把它提走，那是一趟看得见的活动失败。
 */
export function hoistsSystemMessages(model: Model): boolean {
  return model instanceof EndpointModel && model.systemMessages === "hoisted-to-top";
}

/**
 * 状态不对时那一句：与 `eventStream.ts` 的 `onopen` 同一行（`HTTP <状态> <正文前 300 字>`），
 * 两趟请求因此对同一份错误说同一件事 —— 端点上写着「哪个参数不对」的那句话不会只在其中一趟丢失。
 */
function statusSentence(status: number, text: string): string {
  const detail = text.replace(/\s+/g, " ").trim().slice(0, 300);
  return `读不出端点的回话：HTTP ${status}${detail === "" ? "" : ` ${detail}`}`;
}
