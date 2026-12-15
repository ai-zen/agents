import type { AgentError } from "./AgentError.js";

/**
 * Agent Abstraction Layer
 */
export namespace AgentNS {
  export enum Role {
    Unknown = "unknown",
    System = "system",
    User = "user",
    Assistant = "assistant",
    Function = "function",
    Tool = "tool",
  }

  export enum MessageStatus {
    Unknown = "unknown",
    Pending = "pending",
    Completed = "completed",
    Error = "error",
    Aborted = "abort",
    Writing = "writing",
  }

  export enum FinishReason {
    Unknown = "unknown",
    Stop = "stop",
    Length = "length",
    ContentFilter = "content_filter",
    FunctionCall = "function_call",
    ToolCalls = "tool_calls",
  }

  export interface FunctionCall {
    arguments?: string;
    name?: string;
  }

  export interface ToolCall {
    index?: number;
    id?: string;
    type?: string;
    function?: FunctionCall;
  }

  export interface ImageUrlContentSection {
    index?: number;
    type: "image_url";
    image_url: {
      url: string;
      /** 图片处理细节级别（如 DeepSeek 视觉模型）：
       *  low 推理前缩放至 512×512，更省 token；high / original 保留原图；auto 自动（当前等价 original） */
      detail?: "low" | "high" | "original" | "auto";
    };
  }

  export interface TextContentSection {
    index?: number;
    type: "text";
    text: string;
  }

  /**
   * 本机素材块：一份字节存在宿主的素材域里，历史里只带它的 id。
   *
   * 它不是厂商的形状：`image_url` 那一份要出网之前才由模型那一侧换出来（字节从素材域取）。
   * 这样历史与库里存的始终是「哪一份素材」，而不是一串 base64 —— 同一张图被两段会话引用时，
   * 磁盘上也只有一份。
   *
   * 这一块与模型无关（`TRD.md` §7）：产出侧只知道「这里有张图、多大、叫什么」，不判这一台模型
   * 收不收得了它。
   *
   * 尺寸与名字是**本机字段**：它们给界面排版与那一行文字用（图还没到时按比例撑开占位框），
   * 出网那一份里一个都不出现 —— 方言在拼请求体时按白名单重排那一段（`models/` 下三个面各一份），
   * 本地这几格因此进不了请求体。非如此不可的理由有两条：一是它们与这一次请求的形状无关（多带一格
   * 就等于替服务方多存一份东西），二是前缀缓存靠的是「同一 (资产, 端点) 的请求体逐字节相同」，
   * 名字换一个、尺寸量不出来时不带，都会让同一个资产发出两种请求体。
   */
  export interface AssetImageSection {
    /** 一片正文的下标：流式拼装时按它把几片接在同一块上 */
    index?: number;
    type: "image";
    /** 素材域里那一份的 id；字节按它在宿主的字节通道上取 */
    assetId: string;
    mimeType?: string;
    /**
     * 这一张图的像素尺寸。产不出来的地方就不给（量不出尺寸的格式、还没解码的字节）——
     * 填一个 `0` 是替界面猜一个它不该拿来排版的数。
     */
    width?: number;
    height?: number;
    /** 名字（文件名那一格）：界面上那一行与读屏软件念的那一句。没有名字就不给，不给空串 */
    label?: string;
  }

  /** Files API 引用内容块（如 DeepSeek Files API）：
   *  file_id 引用已上传文件；file_data 以 base64 data URL 内联（与 file_id 互斥）；
   *  filename 仅 file_data 时可带，不能与 file_id 同现 */
  export interface FileContentSection {
    index?: number;
    type: "file";
    file_id?: string;
    file_data?: string;
    filename?: string;
  }

  export type MessageContentSection =
    ImageUrlContentSection | TextContentSection | FileContentSection | AssetImageSection;

  export type MessageContent = string | MessageContentSection[];

  /**
   * 一条消息里的一个内容块：今天只有「一段文字」与「一张本机素材图」两样。
   * 宿主要遍历历史里的正文时读它；`image_url` / 文件那两段是出网那一刻才有的形状，不在这里。
   */
  export type ContentBlock = TextContentSection | AssetImageSection;

  /**
   * 工具交回给模型的东西：一句文本，或者一组内容块。
   * 只读数组：工具把手里那一份直接交回来，这里不改它的形状；内核把它当正文时自己拷一份。
   */
  export type ToolResult = string | readonly MessageContentSection[];

  /**
   * 推理：模型思考时说的那一部分。
   *
   * 两半各有各的用途，形状上也分开：
   * - `text` 是明文：界面要显示，chat 面下一次请求还要把它发回去（那一面叫 `reasoning_content`，
   *   见 `sdk` 的 `ChatCompletionsModel.wireMessage`）；
   * - `receipts` 是厂商要求原样回传的凭证：Responses 面回 `encrypted_content`、messages 面回
   *   `thinking` 块、chat 面回 `reasoning_details`，且只回传给产出它的那一份配置
   *   （判据是 `Message.modelId`）。有的族只给凭证不给明文（思考被加密，客户端拿到的只有一串
   *   字节），有的族只给明文不给凭证，所以两半都可以缺。
   *
   * 凭证里的每个字段都是厂商的东西，core 不解释：回传时按收到的样子发回去，一个字节都不改。
   * 唯一读的一处是 `id`（有的话），用来判断「这一项是不是已经收过了」—— 同一项被重发时换上
   * 新的那一份，而不是攒成两项。
   */
  export interface Reasoning {
    text?: string;
    receipts?: ReasoningReceipt[];
  }

  /**
   * 一项推理凭证：厂商那边一段思考的续跑凭据。
   *
   * 它只对产出它的那一份模型配置有效，交给别的模型会被直接拒（实测把一处产出的凭证发给同一
   * 网关的另一个模型，回 `400 Responses continuation requires its original connection and model`）。
   * 归属判断由 `Message.modelId` 给出，凭证本身不再带一份。
   */
  export type ReasoningReceipt = Record<string, unknown>;

  export interface Message {
    /** 消息唯一标识，强制必填：`Message` 构造时自动生成（或由 `newMessageId()` 给）。
     *  `formatHistory` 发出去的那一份没有它 —— 那是按白名单重排的另一个对象，不是这条消息本身 */
    id: string;
    /** 这条消息产生的时刻（epoch 毫秒），构造 `Message` 时自动填，不从外面传 */
    createdAt: number;
    name?: string;
    content?: MessageContent;
    function_call?: FunctionCall;
    tool_call_id?: string;
    tool_calls?: ToolCall[];
    /**
     * 产出这条回答的模型配置 id（`config.models` 的那把钥匙），只有 assistant 消息有值。
     *
     * 推理凭证按它判断能不能回传：凭证只对产出它的那一份配置有效。它也是「这条回答是谁说的」
     * 这一事实本身 —— 一段会话换过模型之后，光看消息内容分不出前几句是哪条模型给的。
     */
    modelId?: string;
    /** 模型的思考；没说、没显示、也没给凭证时为 `undefined` */
    reasoning?: Reasoning;
    role: Role;
    status?: MessageStatus;
    finish_reason?: FinishReason;
    /**
     * 产生本条 assistant 消息的那次 API 响应的 token 用量，由流式响应的最后一个 chunk 写入；
     * 只有 assistant 消息有值。
     *
     * 每次请求都会重发完整历史，所以把一段会话里所有 assistant 消息的 `usage` 加起来就是实际
     * 消耗（计费口径）。求和用 `sumUsage()`。
     */
    usage?: Usage;
    /**
     * 本条 tool 消息内「内部委派」产生的累计 token 用量（如 subagent）：
     * 委派跑完时由 `AgentToolLazy` 写进 `ctx.resultMessage`，随消息持久化；
     * 与 `usage`（本条消息自身那次响应）互斥出现。求和用 `sumUsage()`。
     */
    subAgentUsage?: Usage;
    hidden?: boolean;
    omit?: boolean;
    /**
     * 这条 user 消息的来源。「谁说的话」只有这一个来源。宿主注入的隐藏 cwd 消息也要填
     *（`{ kind: "system", label: "cwd" }`）：缺了它，注入消息就会被数进「用户说的话」，
     * 而判据只有一条：`source.kind === "user"`。
     */
    source?: MessageSource;
    /**
     * 这条消息自己出的错，与 `failed` 事件载荷是同一个实例，不另造一个形状。
     *
     * 错误文本不进 `content`：`content` 是模型说的话，写进去之后只要「保留半截」策略一生效，
     * 模型下一次请求就会看到自己「说」了一段 `ECONNREFUSED`。
     * 例外是 `role: tool`：那条消息的 `content` 本来就是给模型读的结果。
     */
    error?: AgentError;
  }

  /**
   * 这条 user 消息的来源。
   *
   * 三格都是文字，不带任何活引用：消息要落库，而 `Agent` 带着 `client`、事件监听器、自己那份
   * `messages` —— JSON 序列化直接成环抛错，硬裁掉之后同一个字段就变成「活的时候有、读回来没
   * 有」，形状当场变形。要让界面跳到那段会话，需要的是会话 id（宿主的财产），不是 agent 引用：
   * core 给 label，宿主自己映射。
   */
  export type MessageSource =
    /** 用户本人说的话 */
    | { kind: "user" }
    /** 另一个 agent 推来的（「补测试」「会话 1」） */
    | { kind: "agent"; label: string }
    /** 宿主、定时器、外部系统注入的（含那条隐藏的 cwd 消息） */
    | { kind: "system"; label: string };

  /** 带正文的 InboxEntry：写进 messages 成一条 User 消息 */
  export interface InboxEntryWithContent {
    /**
     * 写进 messages 成 User 消息时用的 id，由投递方给定 —— 客户端据此乐观回显；缺省则由 core 生成。
     * 只有会写进 messages 的 InboxEntry 才有这一格。
     */
    messageId?: string;
    /** core 补：进来的时刻。注释里用它让模型判断时效 */
    createdAt: string;
    /** 高：内循环里工具跑完后可取；低：只有外循环可取 */
    priority: "high" | "low";
    source: MessageSource;
    /** 原样搬进消息的正文，可以是多模态段数组 */
    content: MessageContent;
  }

  /**
   * 只用于唤醒 agent 的 InboxEntry，自身不写进 messages 成任何消息。
   *
   * 存在的唯一理由是「输入已经在 `messages` 里了」：委派的 subagent、装载好历史的一次性会话，
   * 都是这种情形 —— 待处理的输入已就位，只差触发一次。没有正文就没有消息，所以不靠它写消息，
   * 也没有 `source`。
   *
   * 它不指任何消息（没有 `messageId`）：它领的不是一句话，是一次「接着说」。历史里那一条的 id
   * 只有带正文的条目才有 —— 取件那一声（`inbox-taken`）因此不必、也无法拿它去认「这一把唤醒领的是
   * 哪一句」，那是宿主自己那一套账要问的问题，而那一套账已经由「两张表都以 id 为键」回答了。
   *
   * `priority` 恒为 `low`：内循环只看 high，这种条目天然取不到。
   */
  export interface InboxKey {
    createdAt: string;
    priority: "low";
    content?: undefined;
  }

  export type InboxEntry = InboxEntryWithContent | InboxKey;

  /**
   * 投递入参。三种写法：
   *
   * - 一句话：`send("看一下这个")`；
   * - 一组内容块：`send([{ type: "text", … }, { type: "image_url", … }])`（多模态）；
   * - 信封：要指定优先级与来源时给全 `{ content, priority, source }`（`messageId` / `createdAt`
   *   由 core 补）；什么都不给（或者 `content` 显式为空）= 只唤醒 agent，不落消息。
   *
   * 裸内容补的缺省是「有人现在说了一句」：优先级 `high`、来源 `{ kind: "user" }`。别的来源
   * （异步结果、系统通知、另一段会话寄来的话）本来就得说清自己是谁，它们继续给信封。
   */
  export type InboxInput =
    | MessageContent
    | (Omit<InboxEntryWithContent, "messageId" | "createdAt"> & { messageId?: string })
    | { content?: undefined };

  /**
   * 对外报的三格：「在跑」「压着」「闲」。只由循环的位置与队列里还剩几条决定（`TRD.md` §11），与是否收
   * 投递无关。
   *
   * - `working`：本批已经取出来了，正在跑；
   * - `pending`：还有输入没被取走。它与 `working` 分开，是因为两件事对读的人意义完全不同：
   *   一个是「正在干活」，一个是「有活但没在干」—— 取走开关关着、一趟还没跑过而队列里已压着几条，
   *   或者刚被中断而队列里剩下几条，都落在这一格上。把它并进 `working` 的话，界面上「正在跑哪一步」
   *   那类读数会永远停在一个已经不存在的阶段上；
   * - `idle`：队列真空，且没有正在跑的那一批。
   *
   * 只有 `idle` 表示「真的全干完了」：等在外面的调用方（一次性 agent 的 `runOnce`、另一个会话
   * 派过来的活）等的是这一格，中途那一拍收走结果就等于半截处收走。
   *
   * 「从下一批起还收不投递」不在这一格里，它是另一处状态（`Agent.isInboxOutputPaused`)：
   * 暂停取走期间投进来的那批照跑，跑完报 `idle`（队列真空时）或 `pending`（还剩几条时），而那个
   * 开关仍是 true。压进同一格的话，这一拍报不出两个取值，另一个必然丢。
   *
   * 不报「出过错」：出过错是事实，不是状态（读那条消息的 `status` / `error`）。其余的「是否正在
   * 推理」「在等哪几个工具」全部读活消息与 delta 流推断，不存第二份状态。
   */
  export type AgentState = "working" | "pending" | "idle";

  /**
   * 寿命：常驻还是只用一次，构造期定下。
   *
   * 它不只是「活多久」，而是两种能力的差别：
   * - `resident`：`start` / `stop`，任何调用方都能 `push` 多次 —— 结果以后回来的工具还有接收方；
   * - `one-shot`：`send()` / `runOnce()` 专用；开跑即关闭输入开关（第二次 `push` 抛 `closed`），
   *   它的寿命在调用栈里，栈一退就没有接收方。
   */
  export type AgentLifetime = "resident" | "one-shot";

  export interface Delta {
    name?: string;
    content?: MessageContent;
    function_call?: FunctionCall;
    tool_call_id?: string;
    tool_calls?: ToolCall[];
    /**
     * 这一片带来的推理。`text` 是接着往下写的几个字，`receipts` 是这一片新给的凭证项；
     * 两半都可能缺，缺的那一半不动消息上已有的那一份。
     */
    reasoning?: Reasoning;
    role?: Role;
    status?: MessageStatus;
    finish_reason?: FinishReason;
    hidden?: boolean;
    omit?: boolean;
    /** 这一片带来的用量；服务方在收尾片报，报不报看它，缺不是零 */
    usage?: Usage;
  }

  /**
   * 一次响应的 token 用量。
   *
   * 三项是三家都报的合计；下面三项是细分，报不报看服务方：报了就是事实，没报就缺着 ——
   * 缺不是零，「这次没有命中缓存」与「这家不说缓存」在成本上不是一回事。
   */
  export interface Usage {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    /** 命中了缓存的输入 token（已含在 `prompt_tokens` 里） */
    cached_tokens?: number;
    /** 写进缓存的输入 token（已含在 `prompt_tokens` 里）。Anthropic 那一族的 5 分钟 / 1 小时分档不拆 */
    cache_write_tokens?: number;
    /** 思考用掉的输出 token（已含在 `completion_tokens` 里） */
    reasoning_tokens?: number;
  }

  export interface FunctionDefine {
    name: string;
    description: string;
    strict?: boolean;
    parameters: ToolParameters;
  }

  /**
   * 工具声明的参数结构：一段 JSON Schema，模型照着它填 `arguments`。
   * 形状由工具自己写，内核不解释它 —— 只原样转给模型那一侧，所以这里收的是一段任意的 JSON 对象。
   */
  export type ToolParameters = Record<string, unknown>;

  export interface ToolDefine {
    type: "function";
    function: FunctionDefine;
  }
}
