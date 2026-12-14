import AsyncQueue, { QueueInputPausedError } from "@ai-zen/async-queue";
import EventBus from "@ai-zen/event-bus";
import { AgentNS } from "./AgentNS.js";
import type { ChatParams, ChatRequest, Model } from "./Model.js";
import { AgentContext } from "./AgentContext.js";
import type { UnknownToolContext } from "./AgentContext.js";
import { AgentError } from "./AgentError.js";
import { PickRequired } from "./Common.js";
import { ToolCallContext } from "./ToolCallContext.js";
import { Message } from "./Message.js";
import { inboxEntryMessage } from "./Inbox.js";
import { reconcileAbortedToolRounds } from "./AbortedToolRounds.js";
import { reconcileAbortedMessages } from "./AbortedMessages.js";
import { applyChunk } from "./applyChunk.js";

/** 钩子的统一返回值：返回 string 表示拒绝，本次请求或本次调用不执行；返回 `undefined` 或 `void` 表示放行 */
export type HookResult = string | void | Promise<string | void>;

/** 外循环的上下文：本批从队列取到的 InboxEntry */
export interface OuterLoopContext {
  agent: Agent;
  /** 本批从队列取到的 InboxEntry（可能含不带正文的条目） */
  entries: AgentNS.InboxEntry[];
}

/**
 * 内循环的上下文，对应一次请求。
 *
 * `request` 是本次要发出的请求体，不是 `agent.messages`：它按可见性重新筛选过，且只用于这一次。
 * 钩子可以直接修改它（包括其中的 `messages`）。发出去的那一份与 `agent.messages` 不是同一个对象。
 */
export interface InnerLoopContext {
  agent: Agent;
  /** 这一次要发出去的中性请求：钩子可以改它（例如把本地附件换成这一次能发的内容段） */
  request: ChatRequest & { messages: AgentNS.Message[] };
}

/**
 * 生命周期与状态类钩子的上下文。
 *
 * 这类钩子同样带 `agent`：插件在这些时刻通常需要读取或修改它，例如在空闲之后重建会话，就要先拿到
 * agent。若不提供，插件只能在其他钩子中设法取得同一个对象，平白多出一个中间状态。
 */
export interface LifecycleContext {
  agent: Agent;
}

/** 工具钩子的上下文（`toolCall` 就是交给 `Tool.exec` 的那个实例） */
export interface ToolHookContext {
  agent: Agent;
  toolCall: ToolCallContext;
}

/** 委派边界的上下文：`agent` 发起委派，`subAgent` 是被委派的那一个 */
export interface SubAgentHookContext {
  agent: Agent;
  subAgent: Agent;
  toolCallContext: ToolCallContext;
}

/**
 * 父 agent 名册中的一项，对应一次委派。
 *
 * 要查阅 subagent 说过的话，从名册取到该项，再读它的 `messages`：那些内容只存在 subagent 自己的
 * 对象里。
 *
 * `agent` 是活引用，与事件中带出去的是同一个对象，不是副本，因此它是该 subagent 消息的唯一来源。
 * 也正因如此，这一项不能序列化，也不能写入数据库；`source` 中不放 `Agent` 引用是同样的理由。
 */
export interface SubAgentEntry {
  /** 委派那次工具调用的 id，客户端据此把 subagent 的消息分到那一栏 */
  toolCallId: string;
  /** 被委派的那个 agent 本身（活引用） */
  agent: Agent;
  /**
   * 这次委派所用的工具名，即模型调用的那个委派工具的名字。
   *
   * core 只认识这一个名字。subagent 在 AgentDefinition 中的名字由 `buildAgent` 提供，属于外部的
   * 定义，core 不读取定义文件。因此这里记录的是「调用了哪个工具来做这件事」，而不是「这个 subagent
   * 是谁」。
   */
  name: string;
  /** 派遣时刻（ISO 8601） */
  startedAt: string;
  /** 结束时刻；`null` 表示仍在运行。结束时只填入时间，不移除整项 */
  endedAt: string | null;
}

/**
 * 插件接口。
 *
 * 每个钩子至多对应一条事件，事件名是把钩子名去掉 `on` 再改为中划线形式。执行钩子与发出事件都经过
 * 同一个入口 `dispatch(hook, ctx, { before?, allowed? })`，两者的先后不由调用点决定。
 *
 * | 钩子 | 能否拒绝 | 事件 | 说明 |
 * |---|---|---|---|
 * | `onInit` | 否 | 无 | 注册后初始化（`init()`），与生命周期无关 |
 * | `onStart` | 否 | `start` | 已启动。事件先发：此时循环已在运行，插件随后才收到通知 |
 * | `onInboxOutputPaused` / `onInboxOutputResumed` | 否 | `inbox-output-paused` / `inbox-output-resumed` | 取件开关发生变化 |
 * | `onInboxInputPaused` / `onInboxInputResumed` | 否 | `inbox-input-paused` / `inbox-input-resumed` | 投递开关发生变化（`stop` / `kill` 会先关闭它） |
 * | `onAbort` | 否 | `abort` | 有人调用 `abort()`（开关原本关闭也会发出） |
 * | `onIdle` | 否 | `idle` | 队列为空且本批已执行完毕（`working` / `pending` 是另外两种状态，没有钩子） |
 * | `onStop` / `onKill` | 否 | `stop` / `kill` | 终结。事件由 `markDead()` 发出，那是「已终结」的唯一出口 |
 * | `onOuterLoopStart` / `onOuterLoopEnd` | 否 | `outer-loop-start` / `outer-loop-end` | 一批的开始与结束 |
 * | `onInnerLoopStart` | 是 | `inner-loop-start` | 在创建 assistant 占位消息之前执行，拒绝后历史中不会多出内容 |
 * | `onInnerLoopEnd` | 否 | `inner-loop-end` | 本次请求结束 |
 * | `onToolStart` | 是 | `tool-start` | 工具存在，询问是否开始执行。拒绝后不发 `tool-start`，因为工具没有执行 |
 * | `onUnknownTool` | 是 | `unknown-tool` | 工具不存在，询问如何回应模型。`unknown-tool` 在钩子之前发出：模型调用了不存在的工具已是既成事实 |
 * | `onToolEnd` | 否 | `tool-end` | 工具执行完毕（只对确实执行过的发出；被拒绝的与未知工具都不发） |
 * | `onSubAgentStart` | 是 | `sub-agent-start` | 拒绝后这次委派不执行 |
 * | `onSubAgentEnd` | 否 | `sub-agent-end` | 委派结束（subagent 已执行完毕，无法撤回） |
 *
 * `onOuterLoopStart` 不能拒绝：钩子执行到这里时本批已从队列取出，拒绝会使这批无人执行。
 * 「是否处理本批」的判断发生在投递之前，一旦投递就必然有人执行。
 *
 * `onToolStart` 与 `onUnknownTool` 是两个彼此独立的钩子，按「工具是否存在」二选一，一次工具调用
 * 只会触发其中一个。若合并为一个，插件必须自行判断工具是否存在，才能确定这次钩子的含义。
 *
 * 没有对应钩子的事件（`inbox-added` / `inbox-taken` / `inbox-cleared` / `message-*` / `delta` /
 * `request-ready` / `request-open` / `response-finished` / `denied` / `failed` /
 * `observer-failed`）报告的都是已经确定的事实，插件无法干预。
 */
export interface AgentHooks {
  onInit?(): HookResult;
  onStart?(ctx: LifecycleContext): HookResult;
  /** 取件开关关闭：此后不再取件，已经取出的那批照常执行 */
  onInboxOutputPaused?(ctx: LifecycleContext): HookResult;
  /** 取件开关恢复：重新开始取件 */
  onInboxOutputResumed?(ctx: LifecycleContext): HookResult;
  /** 投递开关关闭：此后无法投递；`stop` / `kill` 会先关闭它 */
  onInboxInputPaused?(ctx: LifecycleContext): HookResult;
  /** 投递开关恢复：重新接受投递 */
  onInboxInputResumed?(ctx: LifecycleContext): HookResult;
  /** 有人调用 `abort()`；开关原本关闭时也会触发 */
  onAbort?(ctx: LifecycleContext): HookResult;
  onIdle?(ctx: LifecycleContext): HookResult;
  onStop?(ctx: LifecycleContext): HookResult;
  onKill?(ctx: LifecycleContext): HookResult;
  onOuterLoopStart?(ctx: OuterLoopContext): HookResult;
  onOuterLoopEnd?(ctx: OuterLoopContext): HookResult;
  onInnerLoopStart?(ctx: InnerLoopContext): HookResult;
  onInnerLoopEnd?(ctx: InnerLoopContext): HookResult;
  onToolStart?(ctx: ToolHookContext): HookResult;
  /** 模型调用了不存在的工具（此时不派发 `onToolStart`）：返回 string 即为该 tool 消息的正文 */
  onUnknownTool?(ctx: UnknownToolContext): HookResult;
  /** 工具执行完毕。只对存在的工具触发，与 `onToolStart` 成对；未知工具没有执行过，不触发 */
  onToolEnd?(ctx: ToolHookContext): HookResult;
  onSubAgentStart?(ctx: SubAgentHookContext): HookResult;
  onSubAgentEnd?(ctx: SubAgentHookContext): HookResult;
}

/**
 * 每条事件都带的三个字段：由谁发出、是这个 Agent 的第几条、在什么时刻发出。
 *
 * `seq` 是这个 Agent 自己的单调序号，从 1 开始，只增不减。订阅者用它判断重复与缺口，也用它确定
 * 「从哪一条接着写」。它是单个 Agent 的序号，不是全局序号：委派时转发上来的事件记录的是父 Agent
 * 自己的序号，因为转发是一次新的发出。
 *
 * `at` 是发出这一刻的 ISO 8601 时间串。
 */
export interface EventBase {
  agent: Agent;
  seq: number;
  at: string;
}

export interface LifecycleEvent extends EventBase {}
export interface StateEvent extends EventBase {
  from: AgentNS.AgentState;
}

/**
 * 取件开关发生变化：关闭（`inbox-output-paused`）或恢复（`inbox-output-resumed`）。
 *
 * 载荷只包含 agent 与每条事件的 `seq` / `at`。「此刻是否取件」请直接读
 * `agent.isInboxOutputPaused`，事件中不再重复携带。
 *
 * 它与「运行 / 空闲」是两处独立的状态，因此它的变化不会被当作状态切换：它只表示开关本身变了。
 */
export interface OutputEvent extends EventBase {}

/**
 * 投递开关发生变化：关闭（`inbox-input-paused`）或恢复（`inbox-input-resumed`）。
 *
 * 载荷同样只包含 agent 与每条事件的 `seq` / `at`（现读 `agent.isInboxInputPaused`）。它与取件开关
 * 相互独立，两条事件不会互相替代。
 */
export interface InputEvent extends EventBase {}

/**
 * 有人调用了 `abort()`。
 *
 * 它表示一次明确的中断意图，不是开关变化的副作用：取件开关可能原本就是关闭的，此时不会发出
 * `inbox-output-paused`，但这次中断确实发生了。要判断「在途请求是否被中断」，请读对应消息的
 * `status`（`aborted`）。
 */
export interface AbortedEvent extends EventBase {}

/**
 * 队列在三个时刻发出事件：`inbox-added` / `inbox-taken` / `inbox-cleared`。
 *
 * 持久化建立在这三条事件之上：inbox 每次变化都立即入库，不按批累积，也不依赖定时快照。这三条只是
 * 通知，不是唯一的信息来源：任何时候都可以用 `agent.inboxPending` 重新读取队列，与库中的记录核对。
 * 若只保留事件而不提供重读，事件便成了唯一来源，而事件必然会漏。
 *
 * 新增一条（`inbox-added`）。载荷即该条目：包含 `messageId` / `createdAt` / `source` 与正文；只用
 * 于唤醒 agent 的条目没有正文。
 */
export interface InboxAddedEvent extends EventBase {
  entry: AgentNS.InboxEntry;
}

/**
 * 这些 InboxEntry 已离开队列（被取走），并且它们对应的消息已经写入。
 *
 * 为什么取件也要发出事件：持久化要求 inbox 每次变化都入库。若只报入队、不报取件，宿主只能靠快照
 * 覆盖，无法保持实时；而仅靠增量则必然对不上：不带正文的条目被取走时没有任何其他事件，因为它不
 * 产生消息，取件与从未存在过无法区分。
 *
 * 为什么排在写入 messages 之后：若崩溃发生在两步之间，
 * - 「消息已写入、InboxEntry 仍在」：恢复时按 `messageId` 去重即可修复，可以挽回；
 * - 「InboxEntry 已消失、消息未写入」：那段内容无处查证，无法挽回。
 */
export interface InboxTakenEvent extends EventBase {
  entries: AgentNS.InboxEntry[];
}

/** 队列被清空（作废，而非取件）：载荷是被丢弃的条目，保持原有顺序。 */
export interface InboxClearedEvent extends EventBase {
  entries: AgentNS.InboxEntry[];
}

export interface MessageEvent extends EventBase {
  message: AgentNS.Message;
  /** 这条消息属于某个 subagent（仅当委派工具转发时才有） */
  subAgent?: Agent;
  /** 引起这次委派的工具调用（与 `subAgent` 同时出现） */
  via?: AgentNS.ToolCall;
}
/**
 * 原始分片的来源。三种取值让接收方直接知道该放到哪里：自己的消息、某个 subagent 的消息，或者
 * subagent 中某次工具调用的消息。
 */
export type DeltaSource =
  { message: AgentNS.Message } | { subAgent: Agent; toolCall?: AgentNS.ToolCall };

export interface DeltaEvent extends EventBase {
  /** 分片本身，原样保留，不做任何改动 */
  chunk: unknown;
  source: DeltaSource;
}
/**
 * 一条消息定稿：当前版本即最终版本，此后不再变化。
 *
 * 与 `message-changed` 的区别：后者表示「现在变成了这样」，本条表示「到此为止」。订阅者据此完成
 * 最后一次写入并冲刷；流式输出期间不会发出本条事件。
 *
 * 每条消息恰好一条：`completed` / `error` / `aborted` 三种终态都算；出生即终态的消息（用户输入、
 * 系统注入）在出现后也会立即补一条。被删除的消息没有本条事件，删除属于另一件事。
 */
export interface MessageFinishedEvent extends EventBase {
  message: AgentNS.Message;
}
export interface RequestReadyEvent extends EventBase {
  /** 本次要发出的中性请求（已按可见性筛选，钩子可以修改） */
  request: ChatRequest & { messages: AgentNS.Message[] };
}
/** 请求已交给 `client` 且响应头已到达（已取得流对象）：服务端受理了本次请求 */
export interface RequestOpenEvent extends EventBase {
  /** 本轮对应的 assistant 消息（与 `delta` 的 `source.message` 是同一个实例） */
  message: AgentNS.Message;
}
/** 一批（外循环一轮）的开始与结束：载荷是本批从队列取到的条目 */
export interface OuterLoopEvent extends EventBase {
  entries: AgentNS.InboxEntry[];
}
/** 模型调用了不存在的工具（不触发 `onToolStart`，改由 `onUnknownTool` 处理） */
export interface UnknownToolEvent extends EventBase {
  toolCall: AgentNS.ToolCall;
}
export interface ResponseFinishedEvent extends EventBase {
  message: AgentNS.Message;
  /** 这条消息属于某个 subagent（仅当委派工具转发时才有） */
  subAgent?: Agent;
  /** 引起这次委派的工具调用（与 `subAgent` 同时出现） */
  via?: AgentNS.ToolCall;
}
/**
 * 一次请求（向模型要一次答复，以及它引出的工具调用）的开始。
 *
 * `message` 是本轮那条 assistant 占位消息，是活对象而非副本：此刻它的 `status` 仍为 `pending`，
 * 收完之后也还是同一个实例。订阅者可以据此划定事务范围：本轮的所有事实（`request-ready`、
 * `delta`、两条工具事件、`response-finished`）都落在这一对事件之间。
 *
 * 被 `onInnerLoopStart` 拒绝的那一轮不算开始：此时连 assistant 占位消息都没有，没有事实可报告，
 * 因此本条与 {@link TurnFinishedEvent} 都不发出。
 */
export interface TurnStartedEvent extends EventBase {
  message: AgentNS.Message;
}
/**
 * 一次请求的结束。`message` 与开始那一刻是同一个实例，此时状态已经确定（`completed` / `error` /
 * `aborted`），订阅者据此结算用量并冲刷。
 *
 * 被中断或出错的那一轮同样会发出本条：它表示「这一轮到此为止」，不表示「这一轮顺利完成」。
 */
export interface TurnFinishedEvent extends EventBase {
  message: AgentNS.Message;
}
export interface ToolStartedEvent extends EventBase {
  toolCall: AgentNS.ToolCall;
  /** 这个工具在某个 subagent 中执行（仅当委派工具转发时才有） */
  subAgent?: Agent;
  /** 引起这次委派的工具调用 */
  via?: AgentNS.ToolCall;
}
export interface ToolFinishedEvent extends EventBase {
  toolCall: AgentNS.ToolCall;
  result: AgentNS.Message;
  subAgent?: Agent;
  via?: AgentNS.ToolCall;
}
export interface SubAgentEvent extends EventBase {
  subAgent: Agent;
  toolCall?: AgentNS.ToolCall;
}
export interface DeniedEvent extends EventBase {
  hook: string;
  reason: string;
  /**
   * 结构化的事实，供宿主与插件使用。core 自身发出的是 `{ toolCall }` 与 `{ toolCall, subAgent }`。
   *
   * 为什么不并入 `reason`：`reason` 是给模型或人阅读的文案；需要按结构化字段判断的调用方只能退化
   * 为解析字符串。
   */
  detail?: unknown;
}
export interface FailedEvent extends EventBase {
  error: AgentError | Error;
  /** 出错的那条消息（如果有），与 `message.error` 是同一个实例 */
  message?: AgentNS.Message;
}

/**
 * 订阅者自身出错：{@link Agent.on} 注册的某个订阅者抛出了异常。
 *
 * 它与 `failed` 都表示「出错了」，区别在于：
 * - `failed` 表示本次请求或本次工具调用失败，属于 Agent 自身的问题，对应消息的 `status` 与
 *   `error` 会随之变化；
 * - `observer-failed` 表示订阅者自身抛出异常。订阅者只做观察，被观察的 Agent 照常运行，消息、
 *   状态与队列都不因此改变。
 *
 * 单独设置本条事件的原因：观察是旁路，不属于 Agent 的一部分。宿主写库、推送、运行时转发，任何
 * 一处抛出异常都只应记在该订阅者名下，不应沿着 `emit` 传进外循环或内循环：磁盘写满不应连带中断
 * 推理。收成事件之后，这一事实仍然对外可见，其他订阅者也能收到它，可用于记录日志。
 */
export interface ObserverFailedEvent extends EventBase {
  /** 抛错的那条事件名（即该订阅者所订阅的事件） */
  event: keyof AgentEvents;
  /** 订阅者抛出的异常；非 `Error` 的已统一转换为 `Error` */
  error: Error;
}

/**
 * 事件表。事件中带出的是活对象本身，不是副本：收到事件的一方持有的就是那条消息、那个 InboxEntry、
 * 那个分片。副本会成为第二份事实，从交出去的那一刻起就开始过期。
 *
 * 事件只是通知，不是唯一的信息来源：晚到、重复或丢失一条都不影响正确性，读取活对象即可恢复一致。
 */
export interface AgentEvents {
  // 与钩子同名的事件：名字为钩子名去掉 `on`（`onStart` 对应 `start`）
  start: LifecycleEvent;
  stop: LifecycleEvent;
  kill: LifecycleEvent;
  abort: AbortedEvent;
  idle: StateEvent;
  pending: StateEvent;
  working: StateEvent;
  "inbox-output-paused": OutputEvent;
  "inbox-output-resumed": OutputEvent;
  "inbox-input-paused": InputEvent;
  "inbox-input-resumed": InputEvent;
  "outer-loop-start": OuterLoopEvent;
  "outer-loop-end": OuterLoopEvent;
  "inner-loop-start": TurnStartedEvent;
  "inner-loop-end": TurnFinishedEvent;
  "tool-start": ToolStartedEvent;
  "tool-end": ToolFinishedEvent;
  "unknown-tool": UnknownToolEvent;
  "sub-agent-start": SubAgentEvent;
  "sub-agent-end": SubAgentEvent;
  // 没有对应钩子的事件：报告的都是已经确定的事实
  "inbox-added": InboxAddedEvent;
  "inbox-taken": InboxTakenEvent;
  "inbox-cleared": InboxClearedEvent;
  "message-added": MessageEvent;
  "message-changed": MessageEvent;
  "message-removed": MessageEvent;
  "message-finished": MessageFinishedEvent;
  delta: DeltaEvent;
  "request-ready": RequestReadyEvent;
  "request-open": RequestOpenEvent;
  "response-finished": ResponseFinishedEvent;
  denied: DeniedEvent;
  failed: FailedEvent;
  /** 订阅者自身抛出的异常（报告订阅者一侧出错，而非 Agent 失败） */
  "observer-failed": ObserverFailedEvent;
}

/**
 * InboxEntry 的唯一构造函数：`send()`（新投递）与 `restore()`（把旧的 InboxEntry 放回队列）都经过
 * 这里。
 *
 * 一个概念只保留一种形状。若两条路径各写一套，迟早会有一处少一个字段，或者多出一个「反正也没人
 * 读」的字段；而 InboxEntry 需要落库再读回，形状一旦偏离，库中保存的与队列中的就不再是同一件事。
 *
 * 本函数只排列字段，不生成值：`createdAt` 与 `messageId` 都由调用方提供。新投递给出当前时刻与新
 * 生成的 id，恢复则给出存档中的那两个值。于是同一种形状承担两套语义，而代码只有这一份。
 *
 * 没有正文的条目即 `AgentNS.InboxKey`：它不会写入 messages 成为消息，因此没有 `source`，`priority`
 * 固定为 `low`；它身上那一格 `messageId` 指的是「历史里已经有的那一条」—— 不拿它写消息，只让取件
 * 那一声（`inbox-taken`）能指名「这一把唤醒取的是哪一条」。没有它，宿主就分不出一条唤醒被取走过
 * 没有，只能拿时刻先后去猜。
 */
function toInboxEntry(
  fields:
    | { createdAt: string; priority: "low"; content?: undefined; messageId?: string }
    | {
        createdAt: string;
        priority: "high" | "low";
        messageId?: string;
        source: AgentNS.MessageSource;
        content: AgentNS.MessageContent;
      },
): AgentNS.InboxEntry {
  if (fields.content === undefined) {
    return {
      messageId: fields.messageId,
      createdAt: fields.createdAt,
      priority: "low",
      content: undefined,
    };
  }
  return {
    messageId: fields.messageId,
    createdAt: fields.createdAt,
    priority: fields.priority,
    source: fields.source,
    content: fields.content,
  };
}

/**
 * 把投递入参转换成 `toInboxEntry` 所需的字段。
 *
 * 三种写法走同一条路径：一句话、一组内容块，或一个信封（需要指定优先级与来源时）。裸内容采用的
 * 缺省值是「有人在当前时刻说了一句」：优先级 `high`（内循环在工具执行完毕的边界即可取件，不会打断
 * 正在生成的回答），来源 `{ kind: "user" }`，与宿主投递用户原话时的取值完全一致。
 *
 * 其他来源必须自行说明身份（异步结果为 `system` 加 `low`，另一段会话转来的内容为 `agent` 加
 * `low`），这些调用方继续传入信封，因为它们恰恰不是「有人在当前时刻说了一句」。
 */
function inboxFieldsOf(
  input: AgentNS.InboxInput | undefined,
  newMessageId: () => string,
): Parameters<typeof toInboxEntry>[0] {
  const createdAt = new Date().toISOString();

  // 不给入参：仅唤醒 agent
  if (input === undefined) return { createdAt, priority: "low" };

  // 裸内容：一句话，或一组内容块
  if (typeof input === "string" || Array.isArray(input)) {
    return {
      messageId: newMessageId(),
      createdAt,
      priority: "high",
      source: { kind: "user" },
      content: input,
    };
  }

  // 信封（包括显式不带正文、仅唤醒 agent 的写法）
  if (input.content === undefined) return { createdAt, priority: "low" };
  return {
    messageId: input.messageId ?? newMessageId(),
    createdAt,
    priority: input.priority,
    source: input.source,
    content: input.content,
  };
}

/**
 * 一条消息「是否进入上下文」所依赖的两个字段（`status` 与 `omit`）。
 *
 * {@link Agent.repair} 靠它识别本次修复改判了哪几条消息：两个 reconcile 函数都是就地修改（把
 * `aborted` 改为 `completed`、抹掉 `omit`），改完之后无法还原原值，因此在修复之前先记录一份。
 */
function markOf(message: AgentNS.Message): string {
  return `${message.status ?? ""}|${message.omit === true ? "1" : "0"}`;
}

/**
 * 可以拒绝的钩子：返回 string 即为否决（本次不执行），只有它们会跳过后续插件。
 *
 * 这些钩子抛出异常时按 fail-closed 处理：校验本身出错若被放行，等同于没有校验。其他位置抛出异常时
 * 按未返回值处理（fail-open），目的是不终止 agent。
 */
export const DENIABLE_HOOKS = new Set<string>([
  "onInnerLoopStart",
  "onToolStart",
  "onUnknownTool",
  "onSubAgentStart",
]);

/** 各类钩子上下文的并集（每个钩子各有一份，见对应的接口） */
export type HookContext =
  | LifecycleContext
  | OuterLoopContext
  | InnerLoopContext
  | ToolHookContext
  | UnknownToolContext
  | SubAgentHookContext;

/**
 * 被拒绝时 `denied` 载荷中的结构化事实：按钩子取值，取不到则不携带。
 *
 * 集中在这里而不在每个拒绝点各写一遍：`denied` 的 `hook` / `reason` / `detail` 三个字段共同构成
 * 「哪个钩子、为什么、针对谁」，若分三处填写，必然有一处遗漏。
 */
function denialDetailOf(hook: keyof AgentHooks, ctx: HookContext): { detail?: unknown } {
  switch (hook) {
    case "onToolStart": {
      // 该钩子的上下文中 `toolCall` 是 `ToolCallContext`，工具调用本身在其内部字段
      return { detail: { toolCall: (ctx as ToolHookContext).toolCall.tool_call } };
    }
    case "onUnknownTool": {
      // 该钩子的上下文中 `toolCall` 就是工具调用本身
      return { detail: { toolCall: (ctx as UnknownToolContext).toolCall } };
    }
    case "onSubAgentStart": {
      const sub = ctx as SubAgentHookContext;
      return { detail: { toolCall: sub.toolCallContext.tool_call, subAgent: sub.subAgent } };
    }
    default:
      return {};
  }
}

/** 在途的那次请求（含它引出的工具）：只存活到本次请求结束，下一次会重新创建 */
interface Inflight {
  controller: AbortController;
  /** `Promise.race` 的搭档：无论对方是否响应中断，`await` 都会立即返回 */
  abortRx: Promise<void>;
}

export class Agent extends AgentContext {
  /**
   * 这一格的存储。外面读不到它、也写不进来，读写两个口在下面。
   *
   * 为什么不让它是个 public 字段：`state` 是「在跑 / 压着 / 闲」，它一旦与事实不符，没有任何地方会报错
   *（订阅方只会安静地按错的那一格做决定）。收成「私有存储 + 私有写入器」之后，「换格」只剩
   * {@link setState} 一条路 —— 它连事件与钩子一起发，不会有人只改值不发通知。
   */
  private _state: AgentNS.AgentState = "idle";

  /**
   * 对外那一格：在跑 / 压着 / 闲，只由循环的位置决定（语义见 `AgentNS.AgentState`）。
   *
   * 取不收件、取不取走（{@link isInboxOutputPaused}）都不参与它的判断：暂停取走期间投进来的那批
   * 照跑；跑完队列真空报 `idle`，队列里还剩几条报 `pending`。
   */
  get state(): AgentNS.AgentState {
    return this._state;
  }

  /**
   * 写这一格：私有。唯一的合法写法是 {@link setState}（换值 + 发事件 + 跑 `onIdle`）；只有终结
   * 那一处直接赋值（{@link markDead}），理由写在那里。
   */
  private set state(next: AgentNS.AgentState) {
    this._state = next;
  }

  private _hooks: AgentHooks[] = [];
  private bus = new EventBus();
  /**
   * 唯一的一条队列。不带正文的 InboxEntry 也在里面。
   *
   * 它的三个开关就是 core 的那三处状态，core 不另存一份（存两份就得在两处同时改，迟早漂出一份
   * 「以为还在收件、其实开关早关了」）：
   * - 收不收投递 = `isInboxInputPaused` —— `stop()` / `kill()` 各自 `pauseInboxInput()`；
   * - 以后还有没有新条目 = `isDone` —— `stop()` / `kill()` 各自 `done()`（关门就是「不再有条目」，
   *   不是另一处状态）；
   * - 此刻是否取走 = `isInboxOutputPaused` —— {@link isInboxOutputPaused} 直接读它。
   */
  private inbox = new AsyncQueue<AgentNS.InboxEntry>();

  /** `kill()` 调过：硬着陆，存量作废。只管 `kill()` 这个动作做过没有（是否收新条目问队列的 `isInboxInputPaused`） */
  private killed = false;
  /**
   * `stop()` 调过 —— 自己的判重，不借队列的 `isDone`。
   *
   * 两者不是一回事：`isDone` 说的是「以后没有新条目」，这里问的是「`stop()` 这个动作做过没有」。
   * 借 `isDone` 当判据的话，`kill()` 之后再 `stop()` 会因为「已经 done 了」提前返回，`onStop`
   * 钩子不会跑，而它该跑（它对应「有人要求关门」这个时刻）。
   */
  private stopRequested = false;
  /**
   * 「已终结」这件事实已经报过 —— `stopped` / `killed` 加起来只发一条。
   *
   * 为什么还要一个布尔值：这件事有两个出口（{@link stop} / {@link kill} 本体 —— 没 `start()` 过
   * 时外循环永远跑不到出口；以及外循环出口 —— 那时存量才真的跑完），两个出口都可能触发，因此
   * 需要一个布尔值保证同一事实不重复发出。
   */
  private deathSaid = false;
  /**
   * 终结之后不再变化：它为 `true` 之后，这个 Agent 不再发任何事件。
   *
   * 置位的地方只有 {@link markDead}，而且排在「已终结」那一条事件之后：顺序反过来的话，连那一
   * 条都发不出去。
   */
  private gone = false;
  /** 一次性 agent 已经接收过一次投递（此后关闭输入开关） */
  private fed = false;
  /**
   * 正在报一条 `observerFailed` —— 防递归的那一格。
   *
   * 为什么需要它：订阅 `observerFailed` 的那个订阅者，本身也可能是出错的那一个。不置这个标志，
   * 「报失败」这一步自身失败就会再去报一次失败，一路递归到栈溢出；而那次栈溢出又会穿过 `emit`
   * 打进循环里，恰好是这里要挡住的那件事。置位期间再次抛错就不再报。
   */
  private reportingObserverFailure = false;
  /**
   * 「这条消息的定稿报过没有」—— {@link settle} 的判重那一格。
   *
   * 为什么非要它：会把状态推到终版的地方有好几个（正常收尾、中断、出错、工具定型、装载时的修
   * 尾），而「这条定稿了」只该报一次。把判重放在一个地方，好过每个调用点各判一次。
   *
   * 用 WeakSet 而不是加一格字段：消息本身是可被外部丢掉的对象，记在它旁边的表按它自己算数，
   * 消息没了这一项也跟着没了（不占着不放）。
   */
  private readonly settled = new WeakSet<AgentNS.Message>();
  /**
   * 这个 Agent 发出的第几条事件：{@link emit} 每发一条加一，从 1 开始，只增不减。
   *
   * 它是「一次发出」的属性，不是载荷的属性：载荷里没有它，只有事件出口填它。
   * 终结之后号不再增加 —— 门先关、号后加，所以「号 = 收到的条数」。
   */
  private seq = 0;

  /** `start()` 的那句 promise：直到终结才 resolve，且不 reject */
  private runPromise?: Promise<void>;
  /** 在途的那一次请求（没有正在发请求 / 跑工具时是 `undefined`） */
  private inflight?: Inflight;

  constructor(options: PickRequired<AgentContext, "model">) {
    super(options);
  }

  /**
   * 订阅一个事件，返回取消函数（订阅者自己管生命周期）。
   *
   * 观察是旁路：订阅者抛错就地接住，转成 `observerFailed` 报出去，不打断被观察的 Agent。
   * 底下的 `EventBus.emit` 只是一路 `forEach` 过去，没有 try/catch（它是外部包，不在这里改），
   * 所以隔离落在这一侧：注册到 bus 上的是下面这层包装函数，而退订仍按它解，订阅与退订一一
   * 对应。
   *
   * 抛过一次不移除订阅者：下一次也许就正常了（磁盘写满是一阵一阵的），移除等于替它做了决定。
   * 同一事件上的其他订阅者照常收到 —— 一个订阅者抛错不该影响其他订阅者的观察。
   */
  on<K extends keyof AgentEvents>(type: K, handler: (payload: AgentEvents[K]) => void): () => void {
    const wrapped = (payload: AgentEvents[K]) => {
      try {
        handler(payload);
      } catch (error) {
        this.reportObserverFailure(type, error);
      }
    };
    const subscription = this.bus.on(type as string, wrapped as (...args: any[]) => any);
    return () => subscription.dispose();
  }

  /**
   * 一条订阅者抛错的事实：收成 `Error` 之后当 `observerFailed` 发出去。
   *
   * 非 `Error` 的抛出物收成 `Error`，与 {@link dispatchHook} 里那一处同一个口径：拿到事件的人
   * 不必再分「这次是 Error 还是一个字符串」。
   *
   * 走 `this.emit` 而不是直接写 `bus`：这条事实其他订阅者同样应当收到（宿主以后拿它记日志），
   * 而且它自身也要过一遍同样的包装函数，于是出错的那一个即使订的正是它，也只在
   * `reportingObserverFailure` 那一道上被忽略一次。
   */
  private reportObserverFailure(event: keyof AgentEvents, thrown: unknown): void {
    if (this.reportingObserverFailure) return;

    this.reportingObserverFailure = true;
    try {
      const error = thrown instanceof Error ? thrown : new Error(String(thrown));
      this.emit("observer-failed", { agent: this, event, error });
    } finally {
      this.reportingObserverFailure = false;
    }
  }

  /**
   * 发一个事件。
   *
   * 公开是因为委派工具要把 subagent 的事件按同一套名字发到父身上：不为 subagent 另起一套平行
   * 名字，只多「哪个 subagent + 哪个工具调用」两格。
   *
   * 序号与时刻由这一个出口填（`seq` / `at`，见 {@link EventBase}）：它们是「一次发出」的属性，
   * 不是载荷的属性，调用点照旧只给「谁 + 载荷」。让每个调用点各填一次就是同一件事写五遍，而五
   * 个调用点里的号迟早重复；号一旦重复，订阅者判断缺口时就没有可靠依据。
   * 委派转发上来那一份带着子 Agent 的 `seq` / `at`，到这里被父自己的覆盖掉，这正是要的：转发是
   * 一次新的发出。
   */
  emit<K extends keyof AgentEvents>(type: K, payload: Omit<AgentEvents[K], "seq" | "at">): void {
    // 终结之后不再变化：这一条之后不再有任何事实。
    //
    // 这道门拦住的是：`kill()` 之后仍在收流的那一次请求，它的收尾会再走一遍 `messageChanged`
    // （`touch`），甚至再冒一个 `failed`，而「订阅者在此之后拿不到任何事实」是这一层的承诺。
    // 丢掉的那几条不必补：重启装配时 `AgentRuntime` 会把 `pending` / `writing` 归成 `aborted`，
    // 历史不会因此缺一块。
    //
    // 门在号前面：终结之后号不再增加，于是「最后一条的 `seq` = 收到的条数」。
    if (this.gone) return;
    this.bus.emit(type as string, {
      ...payload,
      seq: ++this.seq,
      at: new Date().toISOString(),
    });
  }

  /** 注册一个插件 */
  use(hooks: AgentHooks): void {
    this._hooks.push(hooks);
  }

  /** 初始化所有已注册插件 */
  async init(): Promise<void> {
    for (const hooks of this._hooks) {
      await hooks.onInit?.();
    }
  }

  /**
   * 按注册顺序跑钩子。
   *
   * 只有能拒的钩子（{@link DENIABLE_HOOKS}）才短路：它返回 string 就是「这次不跑」，后面的插件
   * 不必再问。其余钩子的返回值没有读者（`setState` / `stop` / `kill` 那些位置根本不看），让它们
   * 短路等于「一个只是返回了 `"好"` 的插件把后面所有插件都跳过了」。非门钩子给了非 `undefined`
   * 就当没给（丢掉，不抛）。
   *
   * 钩子只管插件，事件不从这里发：事件说「发生了什么事」，钩子说「缝在哪儿」。
   */
  async dispatchHook(hook: keyof AgentHooks, ctx?: HookContext): Promise<string | undefined> {
    const deniable = DENIABLE_HOOKS.has(hook as string);

    for (const hooks of this._hooks) {
      const fn = (hooks as Record<string, unknown>)[hook as string];
      if (typeof fn !== "function") continue;

      try {
        const r = await (fn as (ctx?: unknown) => HookResult).call(hooks, ctx);
        // 门：一个字就是判决。非门：返回值没人读，丢掉，接着问下一个插件。
        if (deniable && r !== undefined) return r;
      } catch (error) {
        // 插件抛错不终止 agent：异常会一路穿出 `start()`，循环就此永久停住，而且 `killed` 还是
        // false、输入开关也还开着 —— 这样的 agent 看起来仍在运行，投递进去却不会有进展。
        const wrapped = error instanceof Error ? error : new Error(String(error));
        this.emit("failed", { agent: this, error: wrapped });

        // 门（能拒的那几个，见 {@link DENIABLE_HOOKS}）抛错时按拒绝处理：出错的校验不该放行。
        // 其余位置当作没有返回值，接着问下一个插件。
        if (deniable) return `插件 ${String(hook)} 抛错：${wrapped.message}`;
      }
    }
    return undefined;
  }

  /**
   * 一对钩子与事件的唯一派发口。core 自己的十几对全走这里，先后不在调用点决定。
   *
   * - `before`：事实先成立、事件得先说（`start` 与开关那几条：状态已经翻了，插件是被通知的一方）；
   * - 门拒了 → 发 `denied`（`hook` 与 `detail` 在这里填），一条事件都不发，把理由交回去；
   * - 放行 → 跑 `allowed`：那里的「放行之后还要做的事」与事件一起写（有的要造占位、有的要记账）。
   *
   * 为什么用回调而不是一张「钩子 → 事件」的表：事件的载荷各不相同（有的要 `from`、有的要那条
   * assistant 消息、有的要结果消息、有的要本批 entries），塞进表就得在表里强转上下文；而先后与
   * `denied` 的填充才是这里收掉的东西。
   */
  private async dispatch(
    hook: keyof AgentHooks,
    ctx: HookContext,
    options: { before?: () => void; allowed?: () => void } = {},
  ): Promise<string | undefined> {
    options.before?.();
    const denied = await this.dispatchHook(hook, ctx);
    if (denied !== undefined) {
      this.emit("denied", {
        agent: this,
        hook,
        reason: denied,
        ...denialDetailOf(hook, ctx),
      });
      return denied;
    }
    options.allowed?.();
    return undefined;
  }

  /**
   * 委派边界：先跑钩子（能改、能拒），再发事件（已定）。
   *
   * `onSubAgentStart` 拒了就不发 `subAgentStarted`：那一次委派本来就没开始，也不上名册。没有
   * 造出来的对象不该留下登记（与血缘「拒了把关系撤回去」是同一件事）。
   *
   * 名册的两个时刻都在这里：派遣时加一项，结束时只把 `endedAt` 填上。写在这一处是因为
   * `subAgentStarted` / `subAgentFinished` 这两拍本来就只在这里发，名册与事件于是永远同步，不
   * 存在「事件发了、账没记」的中间态。
   */
  async dispatchSubAgentHook(
    hook: "onSubAgentStart" | "onSubAgentEnd",
    ctx: SubAgentHookContext,
  ): Promise<string | undefined> {
    const denied = await this.dispatchHook(hook, ctx);
    const payload: Omit<SubAgentEvent, "seq" | "at"> = {
      agent: this,
      subAgent: ctx.subAgent,
      toolCall: ctx.toolCallContext.tool_call,
    };

    if (hook === "onSubAgentStart") {
      if (denied === undefined) {
        // 先记账、再发事件：订阅方在 `subAgentStarted` 那一刻就该能从名册里读到这一项
        //（发出去的事件里不该有读不到的东西）。被拒的另走一支，名册里什么都不留。
        this.subAgentRegistry.push({
          toolCallId: ctx.toolCallContext.tool_call.id ?? "",
          agent: ctx.subAgent,
          name:
            ctx.toolCallContext.tool_call.function?.name ?? ctx.toolCallContext.tool?.name ?? "",
          startedAt: new Date().toISOString(),
          endedAt: null,
        });
        this.emit("sub-agent-start", payload);
      } else {
        // 另外两道门（`onInnerLoopStart` / `onToolStart`）被拒时都发 `denied`，这里也发：
        // 「这次委派没跑」是订阅方听得见的一格事实，而理由（那个字符串）也正是那条工具消息的正文。
        this.emit("denied", {
          agent: this,
          hook: "onSubAgentStart",
          reason: denied,
          detail: { toolCall: ctx.toolCallContext.tool_call, subAgent: ctx.subAgent },
        });
      }
    } else {
      // 结束只是标注，不是移除：父照样答得出它跑过什么、最后说了什么。
      // 找不到对应的那一项说明派遣那一拍没有记（被拒了），没什么可标的。
      const entry = this.findSubAgentEntry(ctx.toolCallContext.tool_call.id ?? "", ctx.subAgent);
      if (entry && entry.endedAt === null) entry.endedAt = new Date().toISOString();
      this.emit("sub-agent-end", payload);
    }

    return denied;
  }

  /**
   * 启动并持续等事件。返回值是一个直到终结才 resolve 的 promise，且不会 reject。
   *
   * 幂等：重复调用返回同一句 promise。失败不终结 agent：一次请求失败只是一次请求失败，记在
   * 那条消息的 `error` 上、报一个 `failed` 事件，循环接着等下一个事件。
   * core 自身抛错也走这条路（报 `failed` 再退出循环）：调用方不该在 `await` 上收到一个「框架
   * bug」形状的拒绝，否则调用方会把 bug 当业务错误处理。
   */
  start(): Promise<void> {
    if (this.runPromise) return this.runPromise;

    this.runPromise = this.outerLoop()
      .catch((error: unknown) => {
        this.emit("failed", { agent: this, error: error as Error });
      })
      .finally(() => {
        this.inflight = undefined;
      });

    // 这一对是「事实先说」：循环已经在跑了（`runPromise` 已建），插件随后才被通知
    void this.dispatch(
      "onStart",
      { agent: this },
      {
        before: () => this.emit("start", { agent: this }),
      },
    );
    return this.runPromise;
  }

  /**
   * 关门：不再接输入，存量走完，排空之后才终结。
   *
   * 三件事全交给队列的三个口，core 自己不记状态：
   * - `pauseInboxInput()`：此后 `send()` 由队列抛 `QueueInputPausedError`，core 翻成
   *   `AgentError("closed")`（这个 agent 已经终结）；
   * - `resumeInboxOutput()`：这一句省不掉。`done()` 只是「以后没有新条目」这个信号，它不突破输出
   *   开关：暂停取走期间调 `stop()` 时，消费者正等在该开关上，不翻回来它就永久停在那里，存量没有
   *   人取，`stopped` 也发不出来；
   * - `done()`：宣告没有新条目，迭代器取空存量后自行收尾。
   *
   * 暂停取走（{@link isInboxOutputPaused}）期间调它不作废存量：暂停取走说的是「现在不跑」，stop 说的
   * 是「以后也不跑」，两句叠加的含义是「把已取出的那批跑完为止」。
   *
   * 次序固定：先翻开关与关门，再跑钩子，最后才报「已终结」（{@link markDead}）。「已经终结」这个
   * 事实最后发出：钩子那一刻还能读到一个「正在收尾」的 agent，而订阅方听到 `stopped` 时，开关、
   * 队列、`state` 三样都已经是终结之后的取值。已启动的 agent 由外循环出口报（存量真的跑完才算
   * 终结），未 `start()` 过的由这里当场报 —— 那种情形外循环永远不会跑到出口。
   *
   * 幂等判据是 {@link stopRequested}，不是队列的 `isDone`。
   */
  stop(): void {
    if (this.stopRequested) return;
    this.stopRequested = true;
    this.pauseInboxInput();
    this.inbox.resumeOutput();
    this.inbox.done();
    // 事件在 `markDead()` 里发：它才是「已终结」这一格的唯一出口（这里还只是请求停下）
    void this.dispatchHook("onStop", { agent: this });
    if (!this.started) this.markDead();
  }

  /**
   * 硬着陆：立刻终结，存量作废。
   *
   * 与 `stop()` 只差两处：主动作废存量（`clearInbox()`）与中断在途（`abortTurn()`）。
   *
   * 翻输出开关（`resumeInboxOutput()`）与清空是两件事，都要，但理由不同：
   * - 清空不走取走口（作废与取走是两个口，见 {@link clearInbox}）：开关关着也照样清得掉；
   * - 翻开关是为等在该开关上的循环：不翻回来，迭代器永远停在开关上，收尾走不完、`killed` 发不
   *   出来。清空是同步的，消费者在微任务里才被唤到，所以队列里的内容一定是先被清掉，再轮到它看见
   *   空队列 + `isDone` 而收尾。
   *
   * 次序与 `stop()` 同一条：翻开关与清空，钩子，事件。`kill()` 之后不会补发 `stopped`：终结事件
   * 只有一条（{@link markDead}），而 `killed` 优先于 `stopped`。
   */
  kill(): void {
    if (this.killed) return;
    this.killed = true;
    this.pauseInboxInput();
    this.inbox.resumeOutput();
    this.clearInbox();
    this.inbox.done();
    this.abortTurn();
    // 同上：`kill` 事件由 `markDead()` 发
    void this.dispatchHook("onKill", { agent: this });
    if (!this.started) this.markDead();
  }

  /**
   * 此刻是否还接投递 —— 输入开关的现读（`inbox.isInputPaused`）。
   *
   * `true` 说的是「这道门关了」：此后 `send()` 抛 `AgentError("closed")`。与
   * {@link isInboxOutputPaused} 是两道互不相干的开关：那道管取走，这道管收。关门（`stop` / `kill`）是
   * 这道开关唯一的生产者。
   */
  get isInboxInputPaused(): boolean {
    return this.inbox.isInputPaused;
  }

  /**
   * 关上输入开关：此后投递进不来，正在跑的那批与排队区一件不动。
   *
   * 与 {@link pauseInboxOutput} 的区别：这道开关拦的是投递，那道开关拦的是取走。事件 `input:paused`
   * 由 agent 发（队列不认识事件），与 `output:paused` 对称。幂等；已经关门或已经终结时是空动作。
   */
  pauseInboxInput(): void {
    if (this.inbox.isInputPaused) return;
    this.inbox.pauseInput();
    void this.dispatch(
      "onInboxInputPaused",
      { agent: this },
      {
        before: () => this.emit("inbox-input-paused", { agent: this }),
      },
    );
  }

  /**
   * 打开输入开关：又开始接投递。
   *
   * 关门之后（`stop` / `kill` 动过）它不再开（代码里就拦在那里）：那时队列已经宣告不再有新条目，
   * 再打开等于把 InboxEntry 投给一个不会再有人取走的队列。
   */
  resumeInboxInput(): void {
    if (this.inbox.isDone || !this.inbox.isInputPaused) return;
    this.inbox.resumeInput();
    void this.dispatch(
      "onInboxInputResumed",
      { agent: this },
      {
        before: () => this.emit("inbox-input-resumed", { agent: this }),
      },
    );
  }

  /**
   * 此刻是否取走 —— 另一处状态，与「在干 / 闲」互不影响。
   *
   * `true` 说的是「从下一批起不再取走」：批与批之间不取，已取出的那批照跑。要知道「它现在是否在
   * 跑」读 {@link state}，不要看这处开关。
   *
   * 它是队列那个输出开关的现读（`inbox.isOutputPaused`），core 不另存一份：本方法在 core 里没有
   * 对应的字段，权威在队列。
   */
  get isInboxOutputPaused(): boolean {
    return this.inbox.isOutputPaused;
  }

  /**
   * 翻上不取走开关：只是从此不取走，不中断在途的请求。
   *
   * 已取出的本批算已经开始，让它跑完，从下一批起不再取。要立刻停就用 `abort`。它只关队列的输出
   * 开关：{@link state} 一个字节都不变（跑完该报闲就报闲，开关仍是关着）。事件 `output:paused`
   * 仍由 agent 发，那是给外面的通知，队列不认识事件。幂等；已经关门或已经终结时是空动作。
   */
  pauseInboxOutput(): void {
    // `isDone` = 已经在收尾路上了（stop / kill 动过）。那时再关输出开关，收尾就要等一个
    // 没有人翻回来的开关（`done()` 不突破输出开关），所以在这里拦住。
    if (this.inbox.isDone || this.inbox.isOutputPaused) return;
    this.inbox.pauseOutput();
    void this.dispatch(
      "onInboxOutputPaused",
      { agent: this },
      {
        before: () => this.emit("inbox-output-paused", { agent: this }),
      },
    );
  }

  /**
   * 强制中断：中断在途的请求与工具。
   *
   * 它就是「中断在途 + {@link pauseInboxOutput}」：本批中断之后不能再往下走，所以同时把不取走开关
   * 一并翻上。反过来不成立：`pauseInboxOutput()` 只翻开关、不碰在途的那批，中断在途一定伴随不取走，
   * 不取走不必中断在途。
   */
  abort(): void {
    if (this.inbox.isDone) return;
    // 先中断在途，再翻开关（翻开关那一步会发 `output:paused`），最后才报「有人按了停」——
    // 三件的顺序就是因果顺序：中断 → 从此不取 → 这个事实
    this.abortTurn();
    this.pauseInboxOutput();
    void this.dispatch(
      "onAbort",
      { agent: this },
      {
        before: () => this.emit("abort", { agent: this }),
      },
    );
  }

  /**
   * 翻回不取走开关：又开始取走，只翻开关，不碰 {@link state}。
   *
   * 开的是队列的输出开关：等在该开关上的消费者被一次性全部放行，按原顺序接着取。队列里有条目
   * 的话，外循环一被放行就自己取走、自己报 `working`，那件事归它报，这里不替它说。这里也不取走：
   * 用户连续快速调用 `abort` / `resumeInboxOutput` 时，这一次请求还没收尾完，此刻去取走会让两处同时
   * 写 `messages`。
   */
  resumeInboxOutput(): void {
    if (!this.inbox.isOutputPaused) return;
    this.inbox.resumeOutput();
    void this.dispatch(
      "onInboxOutputResumed",
      { agent: this },
      {
        before: () => this.emit("inbox-output-resumed", { agent: this }),
      },
    );
  }

  /**
   * 投进 inbox，立刻返回。
   *
   * 投不进去就抛 `AgentError`，不静默丢弃：投递方可能是另一个 agent，它需要知道自己投递失败才能
   * 改投（宿主接住这个错，就去执行「新建一个再投」）。而「投不进去」有两种，调用方要能分开，
   * 它们要做的事完全不同：
   * - `closed`：这个 agent 已经终结（`stop()` / `kill()` 动过），再等也不会有人来取；
   * - `input_paused`：只是输入开关暂时关着（有人 `pauseInboxInput()`），`resumeInboxInput()` 之后还能投。
   *
   * 两个码都由 core 定，判断依据是队列自己的两格（`QueueInputPausedError` 只说「不收」，`isDone`
   * 才分得出是哪一种）。队列不认识 agent 的码，这里也不去猜队列的内部状态。
   *
   * 不给 `input`（或给一个没有正文的）只唤醒 agent，不写进 messages 任何消息。
   *
   * `input` 可以是一句话、一组内容块，或者一个完整信封（`{ content, priority, source }`）：
   * 前两种是「有人现在说了一句」，优先级与来源用缺省（`high` + `user`）；要别的取值就给信封。
   */
  send(input?: AgentNS.InboxInput): void {
    // 一次性 agent 只有一条因果链：发起它的那一次投递。此后再投递会被拒绝，
    // 别人投进来的内容会让「等空闲」重新变成无意义的等待。
    if (this.lifetime === "one-shot") {
      if (this.fed) {
        throw new AgentError("closed", `一次性 agent(${this.id}) 只接受第一次投递`);
      }
      this.fed = true;
    }

    const entry: AgentNS.InboxEntry = toInboxEntry(inboxFieldsOf(input, () => this.newMessageId()));

    try {
      this.inbox.push(entry);
    } catch (error) {
      // 不收是队列判的（`pauseInboxInput()` 之后它一个都不收），但那一个错误码盖着两件事：
      // 这个 agent 已经终结（`isDone`）还是只是输入开关暂时关着。别的异常原样往上抛，
      // 那不是「不收」，不该冒充一个业务码。
      if (error instanceof QueueInputPausedError) {
        if (this.inbox.isDone) {
          throw new AgentError("closed", `往已经关了的 agent(${this.id}) 投递`);
        }
        throw new AgentError("input_paused", `agent(${this.id}) 的输入开关暂时关着`);
      }
      throw error;
    }

    // 队列变了，状态那一格是循环位置对队列的派生，跟着重算（报出去的是 `pending`，不是 `idle`）
    this.refreshStateFromInbox();

    // 进队就是一次变化：持久化接在 `inboxAdded` 上。抛出去的那两种不是变化
    this.emit("inbox-added", { agent: this, entry });
  }

  /**
   * 把旧的 InboxEntry 原样放回队列：关掉再打开时，没被处理的那几条还在等。
   *
   * 与 {@link send} 只差一件事：这些 InboxEntry 不是新的。所以不走 `send()`：它会重盖
   * `createdAt`（一重启，排着的 InboxEntry 全变成「刚刚」，而那个时刻存在的唯一理由就是让模型
   * 判断时效），还会再发一条 `inboxAdded`（库里那一条就变成两条）。值全部由调用方给，形状由
   * {@link toInboxEntry} 摆（与 `send()` 同一份），存下来是什么就是什么，这里不生成任何缺省值。
   *
   * 该拒的三种：
   * - 一次性 agent：它只接受一次投递，寿命在调用栈里，恢复它没有任何去处（写错代码，抛裸
   *   `Error`，与「在活着的 agent 上调 `runOnce()`」同一类）；
   * - 已经关门 / 已经终结：队列不会再有人取走，放回去只是把 InboxEntry 交给一个没有人取的队列
   *   （`AgentError("closed")`，与 `send()` 同一个码）；
   * - 形状不全的 InboxEntry：当场抛错优于把不完整的 InboxEntry 放进队列，半截 InboxEntry 会一路
   *   走到写进 messages，到那时出错的位置已经离这里很远。所有 InboxEntry 先全部校验，有一条不合格
   *   就一条都不放回去。
   */
  restore(entries: readonly AgentNS.InboxEntry[]): void {
    if (this.lifetime === "one-shot") {
      throw new Error(
        `restore() 不能用在一次性 agent(${this.id}) 上：它的寿命在调用栈里，没有「重启之后接着等」这回事`,
      );
    }
    if (this.inbox.isDone) {
      throw new AgentError("closed", `往已经关了的 agent(${this.id}) 恢复InboxEntry`);
    }

    for (const entry of entries) {
      if (typeof entry.createdAt !== "string" || entry.createdAt === "") {
        throw new Error("restore() 收到形状不全的InboxEntry：createdAt 必须是被存下来的那个时刻串");
      }
      if (entry.priority !== "high" && entry.priority !== "low") {
        throw new Error("restore() 收到形状不全的InboxEntry：priority 只能是 high / low");
      }
      if (entry.content !== undefined && entry.source === undefined) {
        throw new Error("restore() 收到形状不全的InboxEntry：带正文的InboxEntry必须带 source");
      }
    }
    if (entries.length === 0) return;

    // 形状走 `send()` 那一份（一条概念一种形状），值一个都不动
    const restored = entries.map((entry) => toInboxEntry(entry));
    try {
      this.inbox.push(...restored);
    } catch (error) {
      // 关门那一种上面已经拦过了，这里只剩「输入开关暂时关着」：与 `send()` 同一个码
      if (error instanceof QueueInputPausedError) {
        throw new AgentError("input_paused", `agent(${this.id}) 的输入开关暂时关着`);
      }
      throw error;
    }

    // 与 `send()` 同一处派生：放回来的那几条同样是「还没被取走的输入」
    this.refreshStateFromInbox();
  }

  /**
   * 投递并等到空闲再返回，不关门。
   *
   * 它是「能等」那个形状本身，只给一次性会话（走一条因果链、没有第二个触发方）：常驻会话随时
   * 可能被任意触发方从闲推到忙，「我等它跑完」在那个形状里根本不成立，所以那边只有 {@link send}。
   *
   * 「等到空闲」= {@link waitForState} 那一格：`state` 到了 `idle` 且队列真空。只看 `state`
   * 的话，`sendAndWait()` 之后、外循环取到本批之前它还是 `idle`，那等于没等。
   *
   * 没起来就先起来（一次性会话的寿命在调用栈里，没有人会替它 `start()`）。返回的 `messages` 就是
   * `this.messages` 本身，不拷贝。
   *
   * {@link runOnce} 就是它加 `stop()`。本方法不做任何收尾动作：关不关门、什么时候关，是调用方那
   * 一层的事（`send` 交给下面，`runOnce` 自己关）。
   */
  async sendAndWait(
    input?: AgentNS.InboxInput,
    options?: { signal?: AbortSignal },
  ): Promise<AgentNS.Message[]> {
    if (this.lifetime !== "one-shot") {
      throw new Error(
        `sendAndWait() 只能用在 lifetime 为 "one-shot" 的 agent 上：常驻会话没有「等到跑完」这回事，那边只有 send()`,
      );
    }
    // 有没有待处理的输入：裸内容（一句话 / 一组内容块）算有，信封则看它的 `content`
    const hasContent =
      typeof input === "string" || Array.isArray(input) || input?.content !== undefined;
    if (!hasContent && this.messages.length === 0) {
      throw new Error("sendAndWait() 时 messages 是空的：没有燃料，拧钥匙只会发一个空请求");
    }

    this.start();
    this.send(input);
    await this.waitForState("idle", options?.signal);
    return this.messages;
  }

  /**
   * 跑一次直到终结：起、`sendAndWait`、关门、终结完成、交回消息。
   *
   * 它就是 {@link sendAndWait} 外面套一层收尾，而 `sendAndWait` 自己又是 `start` + `push` + 等
   * 空闲的复合。一次性会话那几步由它收成一句。跑完之后这个 agent 就终结了（终结不可逆，再要一个就
   * 新建）。
   *
   * 返回的 `messages` 就是 `agent.messages` 本身，不拷贝。
   */
  async runOnce(
    input?: AgentNS.InboxInput,
    options?: { signal?: AbortSignal },
  ): Promise<AgentNS.Message[]> {
    if (this.lifetime !== "one-shot") {
      throw new Error(
        'runOnce() 只能用在 lifetime 为 "one-shot" 的 agent 上：它会把这个 agent 关掉',
      );
    }
    if (this.runPromise) {
      throw new Error("runOnce() 只能用在还没 start() 的 agent 上：它会把这个 agent 关掉");
    }

    const death = this.start();

    // 前端掉线、父 agent 被 abort：中断在途、关门、终结，然后把已经跑出来的那部分交回去
    const onAbort = () => {
      this.abort();
      this.stop();
    };
    options?.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      // 一次性 agent 只有一条因果链（就是自己），所以这里的「等空闲」是有归属的；共享会话上做同
      // 一件事毫无意义。
      await this.sendAndWait(input, options);
      this.stop();
      await death;
      return this.messages;
    } catch (error) {
      this.kill();
      await death;
      throw error;
    } finally {
      options?.signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * 清空 inbox（作废排队）并返回被丢掉的 InboxEntry。core 自己从不主动调它：「作废排队」是调用方
   * 的显式决定，不该由「用户按了停」替它猜（唯一例外是 `kill()` —— 硬着陆的含义就是这些
   * InboxEntry 不再执行）。
   *
   * 走的是队列的 `clear()`，不是 `takeAll()`：清空是作废，不是取走。取走要看输出开关（暂停取走时
   * 一件都不给，那是暂时的、InboxEntry 还在排队），作废不看，所以 {@link pauseInboxOutput} 期间调它
   * 照样清得掉，宿主那条 `/free` 才不会在暂停中失效。
   *
   * 清空也是变化，所以报 `inboxCleared`（持久化接在它上面）。事件仍由 agent 发：队列不认识事件。
   * 空队列清一次什么都不发 —— 没变化就没有「有变化就入库」。
   */
  clearInbox(): AgentNS.InboxEntry[] {
    const entries = this.inbox.clear();
    if (entries.length) {
      // 排着的都作废了，那一格重新算一次（一条不剩就是 `idle`），不留在 `pending` 上。
      // 硬着陆（`kill()`）里那一批不算：那一段已经在收尾路上，`state` 由 `markDead()` 直接落成
      // `idle`（绕开 `setState` 的理由写在那里：终结之后不该再发状态变化，更不该再跑 `onIdle`）
      if (!this.killed) this.refreshStateFromInbox();
      this.emit("inbox-cleared", { agent: this, entries });
    }
    return entries;
  }

  /**
   * 撤回：从这条消息起（含它、往后的全部）就地删掉，返回被删掉的那几条（原顺序，`[]` 表示一条
   * 没删）。
   *
   * 删的是历史本身，不是打标记、也不是留个空壳占着位置：删完之后 `this.messages` 里就没有它们
   * 了，下一次请求发出去的历史里也没有。
   *
   * 按 `id` 找那一条：找不到就返回 `[]`，什么都不动、什么都不发 —— 撤回一条不在记忆里的消息，
   * 没有事实可报。找到就在那个下标处 `splice`：就地删，不换数组引用，内核与外面拿着的都是这
   * 一个数组，换掉会让它们手里那份变成不再更新的旧记忆。
   *
   * 每条被删掉的消息报一条 `message-removed`（删掉就是变化，持久化接在它上面；与
   * {@link repair} 同一个出口），先报事实再返回，次序照 {@link clearInbox}。
   *
   * 内核不判「此刻能不能撤」：那一轮是否正在跑、队列里还压着几条，是会话域的词，调用方自己判，
   * 内核只知道自己的记忆长什么样。
   */
  rewind(messageId: string): AgentNS.Message[] {
    const at = this.messages.findIndex((message) => message.id === messageId);
    if (at < 0) return [];

    const removed = this.messages.splice(at);
    for (const message of removed) this.emit("message-removed", { agent: this, message });
    return removed;
  }

  /**
   * 是否已经启动（`start()` 调过没有）。
   *
   * 与 `state` 是两件事：没启动的 agent 也是 `idle`，光看 `state` 分不出「在等事件」和「根本
   * 没有开始等」。
   */
  get started(): boolean {
    return this.runPromise !== undefined;
  }

  /**
   * subagent 的名册：只给外面读。
   *
   * 三个时刻：派遣时加一项、结束时把 `endedAt` 填上（不移除）、外循环每一批的开头清空上一批。
   *
   * 三点：
   * - 它不参与任何内部判断：内循环、取走、续下一次请求、`state` 那一格、中断都不看它。清空点选在
   *   哪儿因此不影响正确性，只影响「外面什么时候读到空」；
   * - 它是名册，不是消息的唯一真相：subagent 说过的话在 `entry.agent.messages` 里，这里只存指针；
   *   所以它随着 agent 存在于内存中，agent 终结或重启之后一并消失（不入库）；
   * - 给出去的是拷贝的数组 + 活的项：读到的是一份临时数组，`push` / `splice` 它改不到名册本身；
   *   而读到的项就是内部那一项（`endedAt` 什么时候填上，读到就是什么）。
   */
  get subAgents(): readonly SubAgentEntry[] {
    return [...this.subAgentRegistry];
  }

  /** 名册本体（`subAgents` 就是它的一份拷贝） */
  private readonly subAgentRegistry: SubAgentEntry[] = [];

  /** 按「工具调用 + 那个 agent」找一项：同一 id 不可能派两次，但两项都对上才算数 */
  private findSubAgentEntry(toolCallId: string, agent: Agent): SubAgentEntry | undefined {
    return this.subAgentRegistry.find(
      (entry) => entry.toolCallId === toolCallId && entry.agent === agent,
    );
  }

  /** 排队中还有几条（宿主显示「待发 N 条」用） */
  get inboxSize(): number {
    return this.inbox.size;
  }

  /**
   * 看一眼排队区：按入队顺序给出此刻还没被取走的 InboxEntry，一个都不取走。
   *
   * 它是「重读的那一半」：事件丢一条、重复一条都不致命，宿主拿它与库里的那份对一遍。
   *
   * 返回的数组是拷贝，InboxEntry 本身还是那一个（不会给出过期副本）。
   */
  get inboxPending(): readonly AgentNS.InboxEntry[] {
    return this.inbox.snapshot();
  }

  /**
   * 外循环：等一批事件，修历史，写进 messages，然后跑内循环。
   *
   * 一句 `for await` 就够：队列自己就是 inbox，也是那根唤醒信号。空着时它等在自己的 `pushRx` 上，
   * 不需要 core 再维护第二套唤醒器。
   *
   * 暂停取走的等待有两处（进来之前一次、每批尾部一次）：于是批与批之间不取走，暂停取走期间到达的
   * InboxEntry 就留在队列里，界面看得见条数、能持久化、恢复时能取回。
   *
   * 这两处等待不用 core 自己写：暂停取走就是把队列的输出开关关上（`pauseInboxOutput()`），
   * `asTakeAll()` 自己会停在开关上，一件不取、不退出，开关一开就按原顺序接着取。core 只负责翻
   * 开关（{@link pauseInboxOutput} / {@link resumeInboxOutput}），不养第二个唤醒器。
   *
   * `state` 那一格不由 `isInboxOutputPaused` 决定：取到一批就是 `working`；本批跑完，队列真空报
   * `idle`、还剩几条报 `pending` —— 哪怕那个开关还开着。两处状态各报各的，于是「暂停取走期间投进来
   * 的那批跑完了，但队列里还压着」与「仍旧暂停取走」两件事都报得出来。
   *
   * 批与批之间那一格也不只由这一趟算：队列一变（投进来一条、排着的被作废）就重算一次
   *（{@link refreshStateFromInbox}），于是输出闸一开始就关着、一趟都没跑过时，投进来的那几句也是
   * `pending`，不必等一个永远不会来的批边界。
   *
   * 已取出的那批算已经开始：`pauseInboxOutput()` 从下一批生效，不把它收回。它可能已经落了消息、跑了
   * 一半工具，放回队头只会造成重复写进 messages。要立刻停就用 `abort`。
   */
  private async outerLoop(): Promise<void> {
    for await (const entries of this.inbox.asTakeAll()) {
      // 名册的清空点：外循环每一批的开头。放在这里是因为它是这批活的开头，而且是唯一一个
      // 「上一批已经彻底跑完、这批还没动」的时刻。它只是给外面读的便利，下面没有任何一行代码
      // 回头看这份名册。
      this.subAgentRegistry.length = 0;

      this.setState("working");

      // 修一遍历史：唯一一次回头看历史的地方，在发请求之前
      this.repair();

      // 写进 messages：带正文的落一条 user 消息，不带正文的什么都不落
      for (const entry of entries) {
        const message = inboxEntryMessage(entry);
        if (message) this.append(message);
      }
      // 写进 messages 完了才报「这些已经离开队列」：宁可重，不可丢。
      this.emit("inbox-taken", { agent: this, entries });

      // 内循环
      const ctx: OuterLoopContext = { agent: this, entries };
      await this.dispatch("onOuterLoopStart", ctx, {
        allowed: () => this.emit("outer-loop-start", { agent: this, entries }),
      });
      await this.innerLoops();
      await this.dispatch("onOuterLoopEnd", ctx, {
        allowed: () => this.emit("outer-loop-end", { agent: this, entries }),
      });

      // 只有真的空了才叫「闲」：队列里还压着几条报 `pending`（没在跑、但有活），不并进 `working`
      // —— 那是「正在跑」那一格，并进去之后界面会把一个已经不存在的阶段一直挂在屏幕上。
      // isInboxOutputPaused 不参与这一判：开关该关着还关着，它只决定下一批什么时候被取走。
      // `isDone`（stop / kill 动过）两格都不报：这已经在收尾路上了，报闲等于告诉外面「还能接着投」。
      if (!this.inbox.isDone) {
        this.setState(this.inbox.size === 0 ? "idle" : "pending");
      }
    }

    // 走到这里就是终结完成：不再有 InboxEntry，本批也都跑完了。
    // 只走 {@link markDead}：它先把 `state` 直接置成 `idle`（不发 `idle`）再报事件。终结
    // 之后的 agent 不该再发出状态变化，而订阅方在 `stopped` / `killed` 那一刻就该读到 `idle`。
    this.markDead();
  }

  /**
   * 修一遍历史：把遗留的 `writing` / `pending` 定型，按「丢」删掉残局，按「填」补上未配对的
   * 工具结果。
   *
   * 判定依据只有两样：消息的 `status`，以及 `tool_calls` 与 tool 消息的配对关系。不需要知道原因：
   * 中断、出错、崩溃三种来路，落到这一步看到的是同一份脏数据。
   *
   * 改了状态的那几条要报 `messageChanged`：`keep` / `fill` 两条策略都是就地改状态
   * （`aborted` → `completed`、`omit` 抹掉）。一条事件都不发的话，客户端手上还是装载时那一版
   * （`writing` → 归一后的 `aborted`），于是「进程崩了、重启后发一句」这条路上，界面上那半截回答
   * 会一直挂着「不进上下文」的标记，而库里与内存里它已经是 `completed`，三处各说各话。删掉的那
   * 几条本来就有 `messageRemoved`，只有「留下但要改判」这一种从前是无声的。
   *
   * 报的是 `messageChanged`（客户端整条替换），不是 `messageFinished`：后者只落库、不推事件。
   */
  private repair(): void {
    // 只为了回答「哪几条被改判了」：reconcile 那两条是就地改，改完就分不出原样
    const before = new Map(this.messages.map((m) => [m, markOf(m)]));

    const removed = [
      ...reconcileAbortedToolRounds(
        this.messages,
        this.abortedToolRoundStrategy,
        this.abortedToolRoundReason,
      ),
      ...reconcileAbortedMessages(this.messages, this.abortedMessageStrategy),
    ];
    for (const message of removed) this.emit("message-removed", { agent: this, message });

    for (const message of this.messages) {
      if (before.get(message) !== undefined && before.get(message) !== markOf(message)) {
        this.touch(message);
      }
    }

    // 修完再整段扫一遍：`keep` 策略是就地改状态（`aborted` → `completed`），不经过上面任何一条
    // 正常路，这里是那个唯一的例外口。已经报过的由 {@link settle} 的 WeakSet 挡掉，所以扫一遍是
    // 幂等的（被删掉的那几条已经不在 `this.messages` 里，它们没有「定稿」）。
    for (const message of this.messages) this.settle(message);
  }

  /**
   * 一次请求与它引出的工具，循环到「刚才没有工具调用」为止。
   *
   * 续行条件只有一条：刚才有工具调用。工具是模型请求的，跑完要把结果送回模型再问一次；没有工具
   * 调用就说明这一次已经说完。没有第二个判据。
   *
   * 这一次请求不看那个开关：暂停取走是队列输出开关的事（`inbox.isOutputPaused`），而开关只在取走
   * 那一刻起作用；已经取出来的那批算已经开始，它要把本批跑完，从下一批起才不再取。所以下面只判
   * `killed`：已终结就不发请求。要立刻停用 `abort`。
   */
  private async innerLoops(): Promise<void> {
    while (true) {
      if (this.killed) return;

      const ctx = this.buildInnerLoopContext();

      // 钩子排在造 assistant 占位之前：拒了就不会留下一条永远停在 Pending 的消息
      // 放行之后才造占位、才发 `inner-loop-start`：被拒的那一趟连占位都没有，
      // 这一对事件也就没有要报的东西（`denied` 由入口发）
      let assistant: Message | undefined;
      const denied = await this.dispatch("onInnerLoopStart", ctx, {
        allowed: () => {
          assistant = new Message({
            id: this.newMessageId(),
            role: AgentNS.Role.Assistant,
            status: AgentNS.MessageStatus.Pending,
            // 这条回答是哪个模型说的：推理凭证按它判断能不能回传，界面也按它区分前后几句。
            // 填的是配置里那条模型的 id（`Model.id`），不是请求体里那个出网名 —— 两条配置 id 不同、
            // 出网名相同的模型，只有这一格分得开
            modelId: this.model.id,
          });
          this.append(assistant);
          this.emit("inner-loop-start", { agent: this, message: assistant });
        },
      });
      if (denied !== undefined) return;
      const message = assistant!;
      if (this.killed) return;

      // 这一趟从这里算起：`inner-loop-start` 排在 `runTurn` 之前，于是这一趟里所有事实
      //（`request-ready`、`delta`、工具的、`response-finished`）都落在这一对之间。
      const hadTools = await this.runTurn(message, ctx);

      await this.dispatch("onInnerLoopEnd", ctx, {
        allowed: () => this.emit("inner-loop-end", { agent: this, message }),
      });

      // `inner-loop-end` 由上面那次 `dispatch` 在钩子之后发，并排在 `landHigh()` 之前：
      // 下一次取走不属于这一趟。
      //
      // 中断与出错的那一趟照样走到这里：`runTurn` 自己接住一切（错误落到那条消息上再返回）、
      // `dispatchHook` 自己接住一切，两个都不抛，所以这一条一定发得出去，订阅者靠它结算用量、冲刷
      // 那一笔。

      if (!hadTools) return;
      // 唯一的取走点：这一次请求刚收尾（工具结果已进 messages）、下一次还没开始。
      // 内循环只看 high：低优先级与不带正文的条目它连看都不看。
      this.landHigh();
    }
  }

  /**
   * 这一次请求的中性形状：谁、说什么、能调什么。
   *
   * 消息是**副本**（消息对象浅拷、内容段数组另拷一份）：钩子会就地改它（附件传输插件把本地的
   * Asset 引用换成这一次能发的内容段），改到 `agent.messages` 上就等于改了记忆、也等于改了库。
   *
   * 筛哪几条是内核的口径（完成了的、没被 `omit` 的），与「怎么发」无关；按目标重排是模型那一侧
   * 的事。
   */
  private buildInnerLoopContext(): InnerLoopContext {
    const request: ChatRequest & { messages: AgentNS.Message[] } = {
      params: { ...this.params },
      messages: this.visibleMessages().map((message) => ({
        ...message,
        content: Array.isArray(message.content) ? [...message.content] : message.content,
      })),
      tools: this.tools.map((tool) => ({
        type: "function" as const,
        function: {
          name: tool.name,
          description: tool.description,
          // 工具声明的那一段 schema 原样转给模型：内核不解释它的形状
          parameters: tool.parameters,
        },
      })),
    };

    return { agent: this, request };
  }

  /** 能进请求的消息：完成了的、没被 `omit` 的（`pending` / `writing` / `error` 那几条不算说过） */
  private visibleMessages(): AgentNS.Message[] {
    return this.messages.filter(
      (message) =>
        (message.status === undefined || message.status === AgentNS.MessageStatus.Completed) &&
        !message.omit,
    );
  }

  /** 这一次请求：发请求、收流、跑工具。返回「刚才是否发生工具调用」 */
  private async runTurn(assistant: Message, ctx: InnerLoopContext): Promise<boolean> {
    const inflight = this.newTurn();
    this.inflight = inflight;

    try {
      this.emit("request-ready", { agent: this, request: ctx.request });

      // 流里交回的就是增量原件（`AgentNS.Delta`），厂商的 chunk 形状留在模型那一侧
      // （`formatStream` 里）。拼进消息的规则只有一份：`applyChunk`。
      //
      // 交给方言的那一份 init 原样往下走：`signal` 是中止，`onopen` 是「响应头到手」那一拍。
      // 后者只能由传输层报 —— 那一刻服务端受理了、流开了，而第一片正文可能还要等很久（推理模型
      // 先想几十秒），等第一次 `next()` 就太晚了。
      let opened = false;
      const open = (): void => {
        if (opened) return;
        opened = true;
        assistant.status = AgentNS.MessageStatus.Writing;
        // 它只说「服务端受理了、流开了」，不说「模型在想」：推理模型冷启动排几十秒是常事。
        this.emit("request-open", { agent: this, message: assistant });
      };

      const events = this.model
        .run(ctx.request, { signal: inflight.controller.signal, onopen: open })
        [Symbol.asyncIterator]();

      let step: IteratorResult<AgentNS.Delta>;
      try {
        step = await events.next();
      } catch (error) {
        throw this.toAgentError(error, "request-failed", inflight);
      }

      // 没有传输层的模型（进程内的替身、将来的别的传输）：它报不出「开了」，这一拍补一次，
      // 免得一条流从头到尾停在 `pending`。报过的这里什么都不做。
      open();

      try {
        while (!step.done) {
          const delta = step.value;
          // `delta` 事件的载荷就是这一片原件：客户端只读消息，不读它
          this.emit("delta", { agent: this, chunk: delta, source: { message: assistant } });
          applyChunk(assistant, delta);

          step = await events.next();
        }
      } catch (error) {
        throw this.toAgentError(error, "stream-failed", inflight);
      }

      if (inflight.controller.signal.aborted) {
        assistant.status = AgentNS.MessageStatus.Aborted;
        this.settle(assistant);
        return false;
      }

      assistant.status = AgentNS.MessageStatus.Completed;
      this.emit("response-finished", { agent: this, message: assistant });
      this.settle(assistant);

      const hadTools = await this.runTools(assistant, inflight);
      // 跑工具的时候按了中断：本批到此为止。再向模型要一次，它就会把整段话接着说完，用户按的那
      // 一下等于没按（`abortRx` 只让正在跑的工具立刻返回，不知道之后该不该续）。
      return inflight.controller.signal.aborted ? false : hadTools;
    } catch (error) {
      // 被中断的那一次回答不是「出错」：它有自己的状态，也不报 `failed`
      if (inflight.controller.signal.aborted) {
        assistant.status = AgentNS.MessageStatus.Aborted;
        this.touch(assistant);
        this.settle(assistant);
        return false;
      }

      const agentError =
        error instanceof AgentError ? error : new AgentError("stream-failed", String(error));
      assistant.status = AgentNS.MessageStatus.Error;
      // 同一个实例：既挂在这条消息上，也进 `failed` 事件
      assistant.error = agentError;
      this.touch(assistant);
      this.emit("failed", { agent: this, error: agentError, message: assistant });
      this.settle(assistant);
      return false;
    } finally {
      this.inflight = undefined;
    }
  }

  /** 把任意来路的错误收成 `AgentError`；被中断的保持原样，不做转换 */
  private toAgentError(
    error: unknown,
    code: "request-failed" | "stream-failed",
    inflight: Inflight,
  ): unknown {
    if (inflight.controller.signal.aborted) return error;
    if (error instanceof AgentError) return error;
    const message = error instanceof Error ? error.message : String(error);
    return new AgentError(code, message, { cause: error });
  }

  /** 这一次请求的中断装置：全新的 controller + `abortRx`，寿命只到这一次 */
  private newTurn(): Inflight {
    const controller = new AbortController();
    return {
      controller,
      abortRx: new Promise<void>((resolve) => {
        controller.signal.addEventListener("abort", () => resolve(), { once: true });
      }),
    };
  }

  /**
   * 中断在途：`abort()` 与 `kill()` 都走它。
   *
   * 「这一次请求是否被中断过」不另存一格：`controller.signal.aborted` 就是那一格，多存一份迟早会
   * 与 controller 不同步。
   */
  private abortTurn(): void {
    this.inflight?.controller.abort();
  }

  /**
   * 并行跑同一次请求里的多个工具，按调用顺序写进 messages 的 tool 消息（不按完成顺序）。
   *
   * 失败即「没给出有效结果」：参数无效、执行抛错、工具不存在、钩子拒都是同一件事，一条 tool 消息
   * 回给模型，引擎不中断、不重试。
   */
  private async runTools(assistant: Message, inflight: Inflight): Promise<boolean> {
    const calls = (assistant.tool_calls ?? []).filter(
      (tc) => tc.type === "function" && tc.function,
    );
    if (calls.length === 0) return false;

    // 先按调用顺序把 tool 消息建好（Pending）：写进 messages 的顺序在这里固定，与谁先跑完无关
    const jobs = calls.map((call) => ({ call, result: this.append(Message.Tool(call)) }));

    await Promise.all(jobs.map(({ call, result }) => this.runOneTool(call, result, inflight)));

    return true;
  }

  private async runOneTool(
    call: AgentNS.ToolCall,
    result: Message,
    inflight: Inflight,
  ): Promise<void> {
    const matched = this.tools.find((tool) => tool.name === call.function?.name);

    // 未知工具是一条独立的事实：模型调了个不存在的东西。它属于「已经发生」，不取决于门怎么判，
    // 所以在门之前就报（被接管、没被接管都有这一条）。
    if (!matched) this.emit("unknown-tool", { agent: this, toolCall: call });

    const ctx = new ToolCallContext({
      agent: this,
      cwd: this.cwd,
      sessionId: this.sessionId,
      tool_call: call,
      tool: matched,
      resultMessage: result,
      signal: inflight.controller.signal,
    });

    /** 定型：先改状态并重发这条消息。`toolFinished` 要等到 `onToolEnd` 之后才发（钩子在前） */
    const finalize = (status: AgentNS.MessageStatus) => {
      result.status = inflight.controller.signal.aborted ? AgentNS.MessageStatus.Aborted : status;
      this.touch(result);
      // 工具消息定型也是「定稿」的一种来路（它不经过 `runTurn` 那几支）
      this.settle(result);
    };

    /** 门的判决（`undefined` = 放行）；出了 try 还要判，所以提到外面 */
    let denied: string | undefined;
    try {
      // 门 —— 按工具在不在二选一，一次调用只发一个钩子：
      //    - 有实现 → `onToolStart`：问「这个工具是否开始跑」；
      //    - 没实现 → `onUnknownTool`：问「模型调用了一个不存在的工具，怎么回应它」。
      //    两个问题不该由一个钩子回答：合成一个的话，插件得自己判断「工具在不在」才知道这次
      //    钩子的含义（`onToolStart` 也就成了「未知时照样发」）。
      //
      //    返回的字符串就是这条 tool 消息的正文：拒绝理由与「未知工具提示」都要能直接写给模型读，
      //    core 不再在前面加自己的前缀。
      // `tool-start` 只在放行之后发：被拒的调用从来没有跑过，也就没有「开始」可言。
      // `unknown-tool` 已经在上面发过（那条事实在门之前就成立）。
      denied = matched
        ? await this.dispatch(
            "onToolStart",
            { agent: this, toolCall: ctx },
            {
              allowed: () => this.emit("tool-start", { agent: this, toolCall: call }),
            },
          )
        : await this.dispatch("onUnknownTool", {
            agent: this,
            toolCall: call,
            availableTools: this.tools,
          });
      if (denied !== undefined) {
        result.content = denied;
        finalize(AgentNS.MessageStatus.Completed);
      } else if (!matched) {
        // 工具不存在 = 没给出有效结果。`onUnknownTool` 若没接管（返回 undefined），走这条默认文案。
        // 判在参数之前：参数解析只对存在的工具有意义 —— 未知工具连实现都没有，告诉模型「参数格式
        // 不对，改改」它会去修一个根本不存在的工具的参数，永远修不好。
        result.content = `未知工具: ${call.function?.name}，没有找到对应的工具实现。`;
        finalize(AgentNS.MessageStatus.Completed);
      } else if (ctx.parseError) {
        // 参数无效 = 同一件事（只对存在的工具才有这一说）
        result.content = `参数解析错误: ${ctx.parseError}\n请检查你提供的参数格式，确保是合法的 JSON。`;
        finalize(AgentNS.MessageStatus.Completed);
      } else {
        // 真跑：与 `abortRx` 赛跑，不管工具是否响应中断，`await` 立刻能返回
        const running = matched.call(ctx.parsedArgs ?? {}, ctx);
        const outcome: AgentNS.ToolResult | undefined = await Promise.race([
          running,
          inflight.abortRx.then(() => undefined),
        ]);
        // 中断那一刻谁先回来是随机的：工具可能已经算完并交回了结果，也可能是被放弃的那一方。
        // 被放弃时 `outcome` 是 `undefined`，但那不等于「没有结果」—— 工具完全可能已经把收场写进
        // 返回值或 `ctx.resultMessage` 上了（内置工具就是这么响应中断的）。无条件盖写会把那份收场
        // 抹成空，所以只有工具真的交回了东西才赋值，否则正文保持原样（没写就还是空，写了就留着）。
        //
        // 被放弃的那一方还欠一个回合：协作式工具在 `signal` 触发的那一拍就 `return` 了，但它的返回值
        // 要等这一拍之后的微任务才落地 —— `abortRx` 赢下 race 时，那份返回值已经在路上，缺的只是一个
        // 接收方。一个事件循环回合（`setImmediate` 排在所有微任务之后）刚好够收下它，也不会把中断拖长：
        // 不协作的工具照样在一回合后放手（那个 promise 继续跑是它自己的事，内核不等它）。
        // 「等工具自己收场」是不能接受的：中断会变成假中断。不等的代价是那句收场进不了历史，等的代价
        // 是中断失效 —— 后者更贵，所以这里只肯等一个回合，多一拍都不等。
        const settled: AgentNS.ToolResult | undefined =
          outcome ??
          (await Promise.race([
            running,
            new Promise<undefined>((resolve) => setImmediate(() => resolve(undefined))),
          ]));
        if (settled !== undefined) {
          // 交回来的可能是一组内容块：那一条消息里存的是数组，拷一份 —— 工具手上那一份不该被后续改动
          result.content = typeof settled === "string" ? settled : [...settled];
        }
        finalize(AgentNS.MessageStatus.Completed);
      }
    } catch (error: any) {
      // 工具消息是例外：它的 `content` 本来就是给模型读的结果，错误文本就该在里面
      result.content = `执行工具 ${call.function?.name} 时出错: ${error?.message ?? String(error)}`;
      finalize(AgentNS.MessageStatus.Completed);
    }

    // `onToolEnd` / `tool-end` 只对「真的跑过」的工具发：被门拒掉的与未知工具都没有跑过，
    // 给成对注册的插件发一个「没有 start 的 end」，等于让它去收尾一件没开始的事。
    if (matched && denied === undefined) {
      await this.dispatch(
        "onToolEnd",
        { agent: this, toolCall: ctx },
        {
          allowed: () => this.emit("tool-end", { agent: this, toolCall: call, result }),
        },
      );
    }
  }

  /**
   * 队列变了（进了一条 / 排着的被作废）：`state` 跟着重算 —— `send()` / `restore()` / `clearInbox()` 三处。
   *
   * 为什么要有这一步：`state` 是循环位置的派生（`TRD.md` §11），而那一格讲的是「还有输入没被取走」
   * ——那条队列的变化不止外循环一个地方：进了一条、排着的被作废、外循环取走一批。只在批边界上
   * 重算的话，输出闸一开始就关着、一趟都没跑过时投进来的那几句永远等不到一个批边界，队列里压着两句
   * 而这一格说 `idle`；清空之后反过来，一条不剩了而这一格还停在 `pending` 上。
   *
   * 跑着的时候不重算（`working`）：那与队列里多了几条、清了没有都无关，本批收尾那一拍由外循环尾
   * 自己报。翻转取走开关（`pauseInboxOutput` / `resumeInboxOutput`）也不经过这里 ——「暂停取件」与
   * 「还有输入没被取走」是两件事，各有自己的事件。
   */
  private refreshStateFromInbox(): void {
    if (this.state === "working") return;
    this.setState(this.inbox.size === 0 ? "idle" : "pending");
  }

  /**
   * 换一格（只换 `state` 这一处；取不取走走 `output:paused` / `output:resumed`，不从这里过）。
   *
   * 置位只有四处，算式只有一条（队列空不空 / 这一批在不在跑）：字段初值就是 `idle`、外循环头
   * （取到一批）是 `working`、外循环尾（队列空了报 `idle`，还剩几条报 `pending`）、以及队列那一刻的
   * 变化（{@link refreshStateFromInbox}：进了一条、或者排着的被作废）。`pauseInboxOutput` /
   * `resumeInboxOutput` / `abort` 一格都不置，它们只翻那个开关。
   *
   * 事件按到达值分名（`idle` / `pending` / `working`），于是「等到某一格」就是订那一类事件，不需要
   * 再维护一套条件变量。
   */
  private setState(next: AgentNS.AgentState): void {
    const from = this.state;
    if (from === next) return;
    this.state = next;
    // 事件名与钩子同一套词：`idle` 对应 `onIdle`；`pending` / `working` 是另两格（没有钩子）
    this.emit(next, { agent: this, from });
    if (next === "idle") void this.dispatchHook("onIdle", { agent: this });
  }

  /**
   * 报「已终结」：`stopped` / `killed` 的唯一出口，一个 agent 只说一条。
   *
   * 两处会走到这里：{@link stop} / {@link kill} 本体（没 `start()` 过，外循环永远跑不到出口），
   * 以及外循环出口（存量真的跑完了）。谁先到谁报，第二个到的不报。
   *
   * 先把 `state` 直接置成 `idle`，再发事件：订阅方在 `stopped` / `killed` 回调里读到的 `state`
   * 应当已经是终结之后的取值。反过来的话，它读到的是 `working`，会有调用方对一个已经终结的 agent
   * 去做「等它闲下来」这类决定，而那个空闲永远不会到来。
   *
   * 这里绕开 `setState` 是有意的：`setState` 会再发一条 `idle`，而「已终结」已经由下面那条
   * 事件说了，一个已经终结的 agent 不该再发出状态变化。
   *
   * 「事件只发一条」与「状态落到 `idle`」是两件事：门关在 `start()` 之前、后来才 `start()` 的那种
   * 情形（存量还要跑完）走到这里时，事件早发过了，但本批的尾部仍要把状态改回 `idle`，否则一个
   * 已经终结的 agent 会永久停在 `working` 上。
   *
   * 这一条发完就把 {@link gone} 置位：此后这个 Agent 不再发出任何事实。
   */
  private markDead(): void {
    this.state = "idle";
    if (this.deathSaid) return;
    this.deathSaid = true;
    this.emit(this.killed ? "kill" : "stop", { agent: this });
    // 顺序不能反：先发出「已终结」这一条，再把门关上。反过来连那一条都发不出去。
    this.gone = true;
  }

  /**
   * 等到某一格，且（目标为 `idle` 时）本批真的跑完了（`runOnce` 的「等空闲」用它）。
   *
   * 为什么「到了那一格」不够：`state` 是循环的位置，`send()` 之后、外循环取到那批之前它还是
   * `idle`，只看 `state === "idle"`，`runOnce` 的等待会在本批还没开始时一步通过，那就等于没等。
   * 所以判据是「`state` 到了目标，且队列里没有压着的 InboxEntry」：前者说循环停在那一格，后者说
   * 没有尚未取走的 InboxEntry；两条同时成立才是「真的闲下来了」。
   *
   * 什么时候重新判：只有「换格」与「终结」这几个时机，批的边界恰好就在它们身上（取到一批 →
   * `working`；本批跑完 → `idle` / `pending`；终结 → `stopped` / `killed`）。排队区自己的变化不发
   * 事件（它是现读的，{@link inboxPending}），所以这里也不订它。
   *
   * 先看当前值再等事件：`once` 型等待在「注册前已经满足」时会永远等不到。`signal` 一响立刻返回，
   * 取消不该被一个可能永远不变的状态卡住。
   *
   * 下面这几个订阅直接接在 `this.bus` 上、不走 {@link on}：它们是内核自己的（只做 resolve），不会
   * 抛错；隔离只落在公开的订阅口上，是给外面的观察者用的。
   */
  private waitForState(target: AgentNS.AgentState, signal?: AbortSignal): Promise<void> {
    const reached = () => this.state === target && (target !== "idle" || this.inbox.size === 0);

    if (reached()) return Promise.resolve();

    return new Promise<void>((resolve) => {
      let fired = false;
      const disposables: Array<{ dispose: () => void }> = [];
      const finish = () => {
        if (fired) return;
        fired = true;
        for (const disposable of disposables) disposable.dispose();
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      const check = () => {
        if (reached()) finish();
      };

      for (const type of ["working", "pending", "idle", "stop", "kill"] as const) {
        disposables.push(this.bus.on(type, check));
      }

      if (signal?.aborted) return finish();
      signal?.addEventListener("abort", finish, { once: true });
    });
  }

  /**
   * 说一条消息定稿了（{@link MessageFinishedEvent}）：这一版是终版，此后不再变。
   *
   * 两件都做才发：状态是终版（`completed` / `error` / `aborted`），且这一条没报过。判重集中在这里、
   * 而不是每个调用点各判一次，理由见 {@link settled}。
   */
  private settle(message: AgentNS.Message): void {
    if (
      message.status !== AgentNS.MessageStatus.Completed &&
      message.status !== AgentNS.MessageStatus.Error &&
      message.status !== AgentNS.MessageStatus.Aborted
    ) {
      return;
    }
    if (this.settled.has(message)) return;
    this.settled.add(message);
    this.emit("message-finished", { agent: this, message });
  }

  /** 追加一条消息并广播 `messageAdded`：广播点放在唯一的追加口上 */
  append(message: AgentNS.Message): AgentNS.Message {
    const appended = super.append(message);
    this.emit("message-added", { agent: this, message: appended });
    // 出生就是终版的那几条（用户说的话、系统注入的）从这里走：出现之后紧接着就是「定稿」
    this.settle(appended);
    return appended;
  }

  /** 就地改完之后重发同一条（同 id）：只靠「新增」事件，订阅方会永远停在 `pending` 上 */
  private touch(message: AgentNS.Message): void {
    this.emit("message-changed", { agent: this, message });
  }

  /** 取走 inbox 里的 high InboxEntry 并落成 user 消息（内循环唯一的取走点） */
  private landHigh(): void {
    const entries = this.inbox.takeAll((entry) => entry.priority === "high");
    if (entries.length === 0) return;
    for (const entry of entries) {
      const message = inboxEntryMessage(entry);
      if (message) this.append(message);
    }
    // 与外循环那处同一口径：写进 messages 之后才报「这些被取走了」
    this.emit("inbox-taken", { agent: this, entries });
  }
}
