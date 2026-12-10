/** 内核对外的那一套语言：一条消息、一片增量、用量、对外报的状态与寿命。 */
export namespace AgentNS {
  export type Role = "system" | "user" | "assistant" | "tool";

  /**
   * 一段内容。`type` 的取值与结构照 MCP 的 ContentBlock，只立这一笔真需要的两种：
   * 文本块，与「本机素材引用」。
   */
  export type ContentBlock = TextBlock | ImageBlock;

  export interface TextBlock {
    type: "text";
    text: string;
  }

  /**
   * 图片块。载荷是本机素材的 id，不是字节：一份字节只该在素材域里存一份，出网前才由方言换成
   * 厂商要的形状。
   * 这里会出什么错：把 base64 塞进历史，同一张图会随每一轮请求重发一次，前缀缓存再也命不中，
   * 库里那一份也跟着涨。
   */
  export interface ImageBlock {
    type: "image";
    assetId: string;
    mimeType?: string;
    width?: number;
    height?: number;
    label?: string;
  }

  /**
   * 一段会话里的一条内容。
   * 这里会出什么错：`finish_reason` 与 `usage` 说的是那一轮请求，不是这段内容 —— 谁把它们当成
   * 正文的一部分去拼或去比对，拼出来的历史就会随端点改口而变。
   */
  export interface Message {
    id: string;
    createdAt: number;
    role: Role;
    /** 内容块按顺序摆开，空内容是空数组 */
    content: ContentBlock[];
    /** assistant 那条说要调哪几把工具；没有工具调用时这一格不出现 */
    tool_calls?: ToolCall[];
    /** `role: "tool"` 那条回答的是哪一次调用：填 `tool_calls` 里那个 `id` */
    tool_call_id?: string;
    /** 这一轮请求为什么停下；流还没走到末帧时这一格不出现 */
    finish_reason?: string;
    /** 这一轮请求花了多少 token；端点只在末帧给 */
    usage?: Usage;
  }

  /**
   * 一次工具调用里那个函数的两格：叫什么、参数是什么。
   * 参数是一段 JSON 字符串而不是对象：流式回来的就是一段一段的字符串，`applyChunk` 把它们拼成
   * 一整串之后才谈得上解析。
   */
  export interface FunctionCall {
    name?: string;
    arguments?: string;
  }

  /**
   * 一次工具调用。`index` 只在拼的过程中有意义：流里那几段靠它归位，出网时要去掉。
   * 这里会出什么错：把 `index` 当成调用本身的身份发出去，同一段对话重发一次请求体就变了 ——
   * 前缀缓存再也命不中，而这一层看不出任何异常。
   */
  export interface ToolCall {
    index?: number;
    id?: string;
    type?: string;
    function?: FunctionCall;
  }

  /** 一个工具声明里那两格：名字、参数 schema；`description` 也是给模型看的，放在外面 */
  export interface FunctionDefine {
    name: string;
    description: string;
    /** JSON Schema，形状由工具自己拥有，内核与方言都只把它原样转手 */
    parameters: unknown;
  }

  /** 交给模型的一份工具声明：这一族的中性写法，`type` 那一层要不要由方言决定 */
  export interface ToolDefine {
    type: "function";
    function: FunctionDefine;
  }

  /** 流里的一片：这一片带来的一段内容、角色与结束原因，以及末帧的用量 */
  export interface Delta {
    /** 一片一个块，不是块数组 */
    content?: ContentBlock;
    role?: Role;
    /** 这一片带来的工具调用分片：按 `index` 归位，`function.arguments` 逐段拼 */
    tool_calls?: ToolCall[];
    finish_reason?: string;
    usage?: Usage;
  }

  export interface Usage {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  }

  /** 对外报的那一格：`pending` 是「还有输入没被取走」，`working` 是正在跑这一轮 */
  export type AgentState = "working" | "pending" | "idle";

  /**
   * 投递分两档：急的能在两次请求之间被取走，缓的等手上这一批跑完才被看见。
   * 用户自己说的话、后台结果、别的会话寄来的话都是急档；只有「排到下一批」的那几类才给缓。
   */
  export type InboxPriority = "high" | "low";

  /**
   * 这条话是谁放进来的。
   * `label` 是给人看的那一个名字（哪一段会话、哪一个后台任务），不参与任何判定；用户自己说的
   * 没有名字，也因此在记忆里不带那行注释。
   * 这里会出什么错：按 `label` 去分支——它是文案，改一次文案就变成一次行为改动。
   */
  export type InboxSource =
    { kind: "user" } | { kind: "session"; label: string } | { kind: "background"; label: string };

  /**
   * 队列里的一条投递。
   *
   * `content` 是投递那一刻的原样正文：那行来源注释是落地成消息时才加上的（`inboxMessage`），
   * 队列里先不动它——同一行队列的重装与重跑因此不会把注释叠上去两遍。
   * `id` 是队列那一行的键，`messageId` 是它落地那条消息的身份；今天两格是同一个值，
   * 分开是因为一份是队列的账、一份是消息的身份。
   */
  export interface InboxEntry {
    readonly id: string;
    readonly messageId: string;
    readonly priority: InboxPriority;
    readonly source?: InboxSource;
    readonly content: readonly ContentBlock[];
    readonly createdAt: number;
  }

  /**
   * 一条消息报给订阅方的两个时刻。用户那条插进去正文就定了，所以只报 `finished` 一次；
   * assistant 那条先报 `created`（正文还空）、定稿时再报一次。
   * 这里会出什么错：只给消息不给相位，订阅方要靠「这个 id 见过没有」自己猜哪一次是定稿，
   * 而订阅是半路挂上来的，见过没见过取决于挂上来的时刻，不在消息身上。
   */
  export type MessagePhase = "created" | "finished";

  /** 常驻（再来一次还用同一个执行体）还是只用一次（跑完就关门） */
  export type AgentLifetime = "resident" | "one-shot";
}
