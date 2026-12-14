/**
 * 对等会话那四把工具（开一段 / 投一句 / 看状态 / 唤醒）的**名字**，以及会话域那一侧答复的**形状**。
 *
 * ## 为什么只有这两样留在这里
 *
 * 四把工具的实现（description、参数表、文案）是可选能力 —— 不装那一颗插件的宿主一个字节都不该带上
 * 它们，所以实现在 `plugins/peer-sessions/`。而这两样核心自己就要读：
 *
 * - **名字**：装配要摘（`workspace/Assembly.ts` 的 `EXCLUDED`：子会话没有 `create_session`，
 *   一次性执行体四把都没有）。摘的依据必须与登记用的那个字面量是同一个 —— 名字写两处，改一处另一处
 *   就静默失效（工具还在，只是从没被摘掉过）。
 * - **类型**：它们描述的是**会话域的结果**，不是工具的入参：`Sessions.openPeerSession` 回的、
 *   `post` 回的、`statusOf` 回的、`wakeForPeer` 回的就是这几支。工具那一层只是把它们原样翻给模型
 *   （拒绝折成结果，不抛异常）。形状留在会话域，因为只有会话域知道 `no-caller` 是什么意思。
 *   反过来，入参的形状（`sessionId` / `content` / `prompt` 那一格）跟着各把工具走，不在这一层。
 *
 * ## 方向
 *
 * 插件 import 核心是允许的（`plugins/peer-sessions/` 从这里取名字与类型），反过来不许
 * （`TRD.md` §9 末句：核心不认识插件）。所以名字与类型在这一边，实现在那一边。
 */

/** `create_session`：开一段 PeerSession，建完即回 */
export const CREATE_SESSION_TOOL = "create_session";
/** `read_session_status`：只问状态 + 一句摘要，绝不返回全量消息 */
export const READ_SESSION_STATUS_TOOL = "read_session_status";
/** `post_message`：给另一段会话投一句话（不等结果，投递不看关系） */
export const POST_MESSAGE_TOOL = "post_message";
/** `wake_session`：给一段没有 agent 的会话把 agent 起回来（可选带一句话） */
export const WAKE_SESSION_TOOL = "wake_session";

/** 本层贡献的候选名（顺序即展示顺序） */
export const PEER_SESSION_TOOL_NAMES = [
  CREATE_SESSION_TOOL,
  READ_SESSION_STATUS_TOOL,
  POST_MESSAGE_TOOL,
  WAKE_SESSION_TOOL,
] as const;

/**
 * 忙不忙 —— 只读的观测值，就是 core 的 `agent.state` 那三格，名字不改：`working` / `pending` / `idle`。
 *
 * 三格是两件不同的事，不能并：`working` 是「正在跑」，`pending` 是「有活压着、但没在跑」（取走
 * 开关关着、或刚被中断而队列里还剩几条），`idle` 是「真的没活」。并成一格的话，模型读到「它在跑」
 * 会等一个其实要自己先去干预（恢复取走）才会到来的回答。
 *
 * 第三格在旧版叫 `queued`：新树的内核与线上那一格都叫 `pending`（`AgentNS.AgentState`、
 * `sessionViewSchema.state`），这一格原样跟着内核走，不另起一个词。
 *
 * 这里没有 `paused`、也没有 `dead`：那两件事不是「忙不忙」—— 一个是输出开关关着（它闲着，
 * 但不会自己动），一个是根本没有 agent 对象。挤进同一格，模型就分不清「它闲着」与「它压根
 * 不是活的」。死活由同一个答复里的 `alive` 说。
 */
export type PeerSessionActivity = "working" | "pending" | "idle";

/**
 * `create_session` 被结构化拒绝的原因。
 *
 * 拒绝是返回结果而不是异常：模型要能读懂并改变策略（「这个 AgentDefinition 没有可用模型，换一个」
 * 「我这一段已经不在库上了，那我自己做」），异常只会把它这一步打断。
 *
 * 只有两条，都是「开不出来」：`model_unresolved`（三级解析一级都没落定）与 `no-caller`
 * （发起方自己那一段会话行已经不在了，于是没有一个项目可以往里放新会话）。
 * `depth_exceeded` 不在这里 —— 「只限一层」由装配解决：子会话手上没有 `create_session`
 * （`workspace/Assembly.ts` 的 `EXCLUDED.child`，用的就是这个文件里的名字常量）。
 */
export type PeerSessionRejectReason = "model_unresolved" | "no-caller";

/**
 * `create_session` 的答案。
 *
 * 成功只给两个字段：`sessionId`（新开那段会话的 id）与可读的 `label`。没有结果 ——
 * 建完即回：这里从来不等那边答完，也不会有任何东西被推回给发起者。
 */
export type PeerSessionCreated =
  | { ok: true; sessionId: string; label: string }
  | { ok: false; reason: PeerSessionRejectReason; hint?: string };

/**
 * `read_session_status` 的答案 —— 判别式：要么「没有这一段」，要么「有这一段」并给出忙不忙与死活。
 *
 * `found: false` 那支的 `status` 就是 `null`：找不到不是一个状态值（忙不忙、活不活都是活对象
 * 身上的事实，找不到就没有对象可读）。把它挤进同一格会让模型把「会话被删了」当成一种可等的情形。
 *
 * 有这一段时只有三格：忙不忙（`status`）、叫什么（`label`）、最近一句说了什么
 * （`lastMessage`：最近一条 assistant 消息的正文摘要，截断到 300 字，超出以省略号收尾；它还没
 * 说过话就是 `null`）—— 这就是「忙不忙 + 最近一句摘要」的全部。
 *
 * `alive: false` 时 `status` 恒为 `null`：没有 Agent 就没有忙闲这个读数，不拿「空闲」充数。
 * 那一支照样有 `label` 与 `lastMessage` —— 会话行还在库里（宿主重启之后所有会话都是这一种），
 * 于是「它最后说了什么」问得出来。
 *
 * 不给全量消息，也不给历史（没有消息数组、没有条数、没有原文）：给了原文模型就会把它当
 * 上下文搬运，token 用量立刻超出预算，而且绕过了本仓自己的上下文管理。
 */
export type PeerSessionStatus =
  | { found: false; status: null }
  | {
      found: true;
      /** 忙不忙（三格，见 {@link PeerSessionActivity}）；没有 Agent 时是 `null`（见下） */
      status: PeerSessionActivity | null;
      /** 死活：那一段此刻还有没有 agent 对象（`false` = 死了，投过去也没人取走） */
      alive: boolean;
      label: string;
      /** 最近一条 assistant 消息的正文摘要（最多 300 字 + 省略号）；还没说过话就是 `null` */
      lastMessage: string | null;
    };

/**
 * `wake_session` 装不起来的原因：与 `create_session` 的第一条同一个（模型三级解析一级都没落定），
 * 只是这里是「已有的一段」在唤醒那一刻装不上，而不是「要新开的一段」建不出来。
 */
export type PeerSessionWakeRejectReason = "model_unresolved";

/**
 * `wake_session` 的答案：没有这一段、装起来了并给出名字与那句话投没投进去、或者这一段还在但 agent
 * 装不起来（拒绝，不是异常）。
 */
export type PeerSessionWoken =
  | { found: false }
  | { found: true; label: string; delivered: boolean }
  | { found: true; label: string; delivered: false; reason: PeerSessionWakeRejectReason };

/**
 * `post_message` 被拒绝的原因 —— 就是投递的三条判据。
 *
 * `gone`：这段会话不在（会话行被删了）；
 * `dead`：会话在，但那边没有 agent 对象，投过去也没有人会取走；
 * `paused`：会话在、agent 也在，但它的输入闸此刻关着（`Session.push` 的 `input-paused`）。
 *
 * 前两条对模型是同一类答复：这句话没投出去，别等回音。第三条是**新增**的一格：旧版没有它，因为
 * 旧运行时是直接 `agent.send()`，闸关着时内核抛的 `AgentError` 冒到了工具外面，变成一条工具错误
 * 消息（模型读到的是一句异常文本）。新树在这里当场折成结构化拒绝 —— 拒绝是结果，不是异常。
 */
export type PeerSessionSendRejectReason = "gone" | "dead" | "paused";

/**
 * `post_message` 的答案。
 *
 * 成功只有两格，都是投递那一刻定得下的：`ok`（收下了）与 `owned`（那一段是不是我开的）。
 * 后者是「回音会不会自己回来」的唯一判据 —— 我开的会话，回答会自己送到我这里；不是我开的，
 * 它的回答回的是它自己的上级。
 *
 * 那边忙不忙、什么时候取走，都不是回执该说的话（那是对未来的断言）。
 */
export type PeerSessionPosted =
  { ok: true; owned: boolean } | { ok: false; reason: PeerSessionSendRejectReason };
