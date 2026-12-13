/**
 * PeerSession（对等会话）的四个工具 —— 直接把模型的话翻成会话域的动作。
 *
 * 旧版这一层要经过一个端口（`PeerSessionPort`），因为那时 SDK 不认识会话；新树里会话就在 SDK
 * （`App.sessions`），所以四把工具直接调 {@link Sessions}，中间不加端口：端口那一层只是「SDK 认不
 * 认识会话」这个问题的一个补丁，问题没了，补丁也该没。
 *
 * ## 上行是拓扑，下行靠正文
 *
 * 谁开的会话，回答就回给谁：一段子会话每说完一段话，会话域把它报给创建它的那段会话（`Sessions`
 * 里那处 `idle` 订阅），不看这句回答本来是回谁的。于是「对方记得汇报」不再是加在它身上的一个
 * 要求 —— 它记不记得，都影响不了这一句送不送得到。收件人是它的创建者；最上面那段会话没有创建者，
 * 它的收件人是人（屏幕）。
 *
 * 反方向没有这层保证：`post_message` 投给一段**不是自己开的**会话时，回答不会回到发件人那里
 * （它回的是它自己的上级）。要回音，发件人必须在正文里明说要它回话，对方才可能用
 * `post_message` 发回来 —— 而「可能」就是全部，这一层不承诺任何未来。
 *
 * ## 为什么这几句话必须同时出现在 description 与返回文案两处
 *
 * 模型只读它拿到的东西 —— 第一次只看得到 description，之后每次调用只看得到返回值。少写一处，
 * 模型要么开始轮询（`read_session_status` 一个接一个，每次都要消耗一次模型调用），要么反过来
 * 一直等一句永远不会来的回音。两边都是它**读到的内容**决定的，不是它记得的东西决定的。
 *
 * ## 投递不承诺任何未来
 *
 * `post_message` 的回执只报两件当场定得下的事：这条收下了、那一段是不是我开的。那边忙不忙、
 * 什么时候取走、取走之后会做什么，都不是这一句话能定下的，写在回执里就是对未来的断言 ——
 * 而未来只能靠观测（`read_session_status`）与它自己送回来的话去读。
 *
 * ## 投递不看关系
 *
 * 谁都能给谁投：`post_message` 只问「目标在不在、活不活」，不问双方的会话是什么关系。平级之间
 * 能不能互发、发了对方理不理，靠的是 agent 自己的知识（它在提示里就知道自己跟谁在说话），
 * 不是一道校验。只有创建还有「只限一层」这条产品限制，而它落在**装配**上：由别的会话开出来的
 * 会话，手上根本没有 `create_session` 这把工具（见 `workspace/Assembly.ts` 的 `EXCLUDED.child`）。
 * 模型手上没有那把工具就不会去试，因此这里不判血缘、也不回 `depth_exceeded`。
 *
 * ## 这四个名字只在这里定义一次
 *
 * 装配那一侧要摘掉 `create_session`（`EXCLUDED.child`），摘的依据必须是同一个字面量：名字写两处，
 * 改一处另一处就静默失效（工具还在，只是从没被摘掉过）。所以名字在这里导出，`Assembly.ts` 来
 * import —— 同一个包内部的依赖，不破分层。
 */
import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { Sessions } from "../Sessions.js";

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
 * `depth_exceeded` 不在这里 —— 见文件开头：这一层用装配解决它。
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

/**
 * 「别轮询」那半句 —— 我开的会话，回答会自己送到我这里。
 *
 * 它替掉的是原来那句「它有话会自己 post_message 回来」：那句把一个义务压在对方身上，而对方
 * 既不知道、也没有被提醒过。路径改由拓扑保证之后，模型这边要做的只有「别去问」。
 */
const OWNED_REPLY_HINT =
  "I created that session, so its answers arrive on their own: every reply it gives is delivered " +
  "to me as a message from it. Nothing is owed by it, and there is nothing to poll.";

/**
 * 「回音不会自己回来」那半句 —— 投给不是自己开的会话。
 *
 * 这一句必须说满三层，缺一层就会出错：不回来（别等）、想让它回来就要在正文里明说、说了也不保证。
 * 只写前两层，模型会把「我说了请回话」当成契约；只写最后一层，它连问都不问。
 */
const UNOWNED_REPLY_HINT =
  "I did not create that session, so nothing comes back to me on its own: its answers go to the " +
  "session that created it, not to whoever posted. If I need a reply I have to ask for one in the " +
  "message itself and ask it to post back to me — only then does it know I am waiting, and even " +
  "then it may decide not to.";

/** 「靠 label 认会话」那半句：`sessionId` 是 UUID，长会话里记不住 */
const LABEL_HINT =
  "Keep `label` next to `sessionId`: if I forget the id later, `label` is how I name this session.";

/** 拒绝各自的一句话：说清「为什么」与「接下来能做什么」 */
const REJECT_HINTS: Record<PeerSessionRejectReason, string> = {
  model_unresolved:
    "No model could be resolved for that session (no session override, no modelId on the agent " +
    "definition, no global default model). Pass `modelId`, or pass an `agentId` that has a model " +
    "bound.",
  "no-caller":
    "This session of mine is no longer in the session list (it was deleted), so there is no " +
    "workspace to open a new session in. Do the work here instead.",
};

/**
 * `wake_session` 被拒绝那一句：模型要知道会话行还在、只是装不起来，以及「再叫一次」不解决它。
 */
const WAKE_REJECT_HINTS: Record<PeerSessionWakeRejectReason, string> = {
  model_unresolved:
    "That session is still there but no agent could be given back to it: no model could be " +
    "resolved for it (no model override on the session, no modelId on its agent definition, no " +
    "global default model), so waking it again changes nothing. Nothing was delivered.",
};

/**
 * `post_message` 被拒绝的三条原因各自的一句话（会话域只回原因，不给文案）。
 *
 * 三条都要说清「这句话没投出去、不会有人回音」，否则模型会等一条永远不会到的话。前两条都不建议
 * 重试：目标还在就等它自己说话，目标已经不在就自己把活干掉。第三条是此刻的状态，不是结局。
 */
const SEND_REJECT_HINTS: Record<PeerSessionSendRejectReason, string> = {
  gone:
    "There is no such session any more: it was deleted, or the host restarted and that in-process " +
    "record is gone (it is now an ordinary session that still shows up in the session list). " +
    "Nothing was sent and no answer will arrive — do the work here instead.",
  dead:
    "That session exists but there is no agent behind it any more, so nobody will take the " +
    "message. Nothing was sent and no answer will arrive — do the work here instead.",
  paused:
    "That session is not taking new messages at this moment (its input gate is closed), so nothing " +
    "was sent and no answer will arrive from this call. This refusal is about that moment, not " +
    "about the session being gone: it is still there, and it has to be opened up over there before " +
    "anything can be posted to it again.",
};

/**
 * 「摘要那一格」那半句：答案里另给一格最近一句的摘要 —— 不是全量、不是历史。
 *
 * 写它的理由与 {@link OWNED_REPLY_HINT} 一样：模型会照着自己拿到的那段话理解能力边界，不说清
 * 「这只是摘要」，它下一句就会以为自己在读对方的会话。
 */
const EXCERPT_HINT =
  "`lastMessage` in this answer is only the beginning of the last thing it said (cut at 300 " +
  "characters), and it is all I get: never that session's full transcript, never its history, " +
  "no message count — do not use this answer to fetch context.";

/**
 * 「回答会去哪」那半句：一段会话只回答创建它的那段会话。
 *
 * 它是「要不要去问」的判据：我开的会话，回答自己会到，这一问只是快照；不是我开的，回答去的是
 * 别人那里，这一问才是我唯一看得到它说了什么的办法。
 */
const ROUTING_HINT =
  "Its replies go to the session that created it, not to whoever asks: if that is me they arrive " +
  "on their own.";

/** 「这一问只是此刻」那半句：它是观测，不是等待 */
const NOW_ONLY_HINT =
  "This is a single check, not a waiting loop: which of those states it is in (or that it is " +
  "not there any more) is a fact about this moment only, and it does not tell me when anything " +
  "will happen. Do not poll it.";

/**
 * 「收下了」那段话（我开的会话）。
 *
 * 只说当场定得下的三件事：进了那边的 inbox、它的回答会自己回来、别去问。不写「它现在在忙 /
 * 会把它叫起来」—— 那是对未来的断言。
 */
const SEND_ACCEPTED_OWNED_HINT = `Accepted: the message is in that session's inbox now. ${OWNED_REPLY_HINT} ${LABEL_HINT}`;

/**
 * 「收下了」那段话（不是我开的会话）。
 *
 * 这一支的重点不是「收下了」，而是「回音不会来」：只报收下等于让模型干等。
 */
const SEND_ACCEPTED_UNOWNED_HINT =
  "Accepted: the message is in that session's inbox now. That is all this call confirms — " +
  `whether or when it acts on the message is not promised. ${UNOWNED_REPLY_HINT} ${LABEL_HINT}`;

/**
 * 给模型的一句话：先把「忙不忙 / 还活不活着」说清（两件事，各自一个字段，不合成一格），
 * 再带上「这一问只是此刻」「摘要只是摘要」「靠 label」三句；活着的时候再说清它的回答会回给谁。
 */
function statusHint(status: PeerSessionActivity | null, alive: boolean): string {
  if (!alive) {
    return (
      "There is no agent behind that session any more (it is dead): nothing will be taken in " +
      `there and no answer will arrive. Do the work here instead. ${EXCERPT_HINT} ${LABEL_HINT}`
    );
  }
  const routing = `${ROUTING_HINT} ${NOW_ONLY_HINT} ${EXCERPT_HINT} ${LABEL_HINT}`;
  if (status === "working") {
    return `It is working: it has work in hand right now. ${routing}`;
  }
  if (status === "pending") {
    return (
      "It is not running anything right now (`pending`): messages are stacked up in its inbox and " +
      "nobody is taking them (its output is paused, or it was interrupted mid-turn). It will not " +
      `answer until it is resumed over there; nobody here can do that for it. ${routing}`
    );
  }
  return `It is idle: it exists and has nothing in hand at this moment. ${routing}`;
}

/** 会话根本找不到（`found: false`）时给模型的一句话：这不是第五格，是「没有这一段」 */
const NOT_FOUND_HINT =
  "There is no record of that session any more: it was deleted. No answer will arrive there. " +
  "If I only remember the `label`, that session can no longer be looked up by it.";

/** 那句交接语投进去了：它现在有事干，与 `post_message` 的「它自己会回来」同一套 */
const WAKE_DELIVERED_HINT =
  "It is up and the message was taken, so it has work in hand now. Whether an answer reaches " +
  "me on its own is the question `post_message` answers — nothing is owed here beyond the wake.";

/** 只唤醒、没带话：这一段重新可以被投递，但它不会自己动起来 */
const WAKE_ONLY_HINT =
  "It is up with nothing in hand, so it will be idle right away. That was the point — the session " +
  "is addressable again, and later post_message calls will reach it instead of failing with " +
  "`dead`.";

/**
 * 造四把工具（顺序即返回顺序）。
 *
 * 四把都是即时返回的：真正的等待在会话域那一侧（那边的 agent 自己在内核的长跑里跑）。
 * 依赖只有会话域一格 —— 它就在根上（`App.sessions`），所以这一层不需要端口，也不需要宿主补齐
 * 任何东西：拿到一个 `Sessions` 就能造出四把工具。
 */
export function createPeerSessionTools(sessions: Sessions): Tool[] {
  return [
    new CreateSessionTool(sessions),
    new ReadSessionStatusTool(sessions),
    new PostMessageTool(sessions),
    new WakeSessionTool(sessions),
  ];
}

/**
 * 发起方是哪一段会话：内核在造执行体时把这一段写进 `ctx.sessionId`，这里只读它。
 * 读不到就是「这个 agent 不属于任何一段会话」（被派出去的子 Agent）：它说的每句话都没有一个
 * 可以署名的身份，而它手上本来就不该有这三把工具 —— 错的装配，当场抛（内核会折成一条工具错误，
 * 而不要给一个说着别的事的拒绝理由）。
 */
function callerOf(ctx: ToolCallContext, tool: string): string {
  const caller = ctx.sessionId;
  if (caller === undefined || caller === "") {
    throw new Error(
      `「${tool}」用不了：这个 agent 不属于任何一段会话（被当成工具派出去的 agent，通过派它的那段会话说话）`,
    );
  }
  return caller;
}

class CreateSessionTool implements Tool {
  readonly name = CREATE_SESSION_TOOL;
  readonly description = [
    "Open a PEER SESSION: a separate session with its own agent that works on `prompt`",
    "alongside this one (own context, own usage, and it stays readable in the session list",
    "afterwards). Use it for work that can happen in parallel with mine instead of blocking me.",
    "This call returns as soon as the session exists: it does not wait for that session's answer.",
    "The answer comes back on its own: I created this session, so every reply it gives is",
    "delivered to me as a message from it. There is nothing to watch and nothing to poll —",
    "and nothing it has to remember to do.",
    "Creating is limited to one level (a peer session cannot open another one); posting a",
    "message is not limited that way — any session may post a message to any other.",
    "Remember the returned `label` as well as `sessionId`: in a long session I may no",
    "longer recall the id, and the label is how I refer to this session.",
  ].join(" ");
  readonly parameters = {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        description:
          "What that session should do. Write it as a self-contained task: the new session " +
          "starts from an empty context and cannot see this session.",
      },
      agentId: {
        type: ["string", "null"],
        description:
          "Agent (by id) that runs the new session (null means the agent of this session)",
      },
      modelId: {
        type: ["string", "null"],
        description:
          "Model id for the new session (null means the usual resolution: session " +
          "> agent definition > global default)",
      },
      label: {
        type: ["string", "null"],
        description:
          'Short readable name for this session (null means no label, e.g. "run the tests"). It is what ' +
          "read_session_status shows and what I use to refer to it later.",
      },
    },
    required: ["prompt", "agentId", "modelId", "label"],
    additionalProperties: false,
  };

  constructor(private readonly sessions: Sessions) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const created = await this.sessions.openPeerSession({
      // 发起方那一段会话行给新会话定项目；读不到它时会话域回 `no-caller`（结构化拒绝）
      from: ctx.sessionId ?? "",
      prompt: requiredText(input, "prompt"),
      ...optionalText("agentId", input),
      ...optionalText("modelId", input),
      ...optionalText("label", input),
    });

    // 结构化拒绝：模型能按字段分支，不用去读自由文本
    if (!created.ok) {
      return json({ rejected: created.reason, hint: created.hint ?? REJECT_HINTS[created.reason] });
    }
    return json({
      sessionId: created.sessionId,
      label: created.label,
      hint: `${OWNED_REPLY_HINT} ${LABEL_HINT}`,
    });
  }
}

class ReadSessionStatusTool implements Tool {
  readonly name = READ_SESSION_STATUS_TOOL;
  readonly description = [
    "Check a session created earlier: whether it is working or idle right now, and whether it",
    "is still alive (`alive: false` means no agent is behind it any more — after a restart that",
    "is every session). With `alive: false` the status is null: there is no agent, so there is",
    "no busy/idle reading to give. `found: false` means there is no such session at all.",
    "About that session the answer gives exactly two facts: whether it is busy (that one state)",
    "and `lastMessage` — a short excerpt of the last thing it said (cut at 300 characters; null",
    "while it has not said anything yet); the `label` is only the name it was created with.",
    "That excerpt is all I get: the answer is never the full transcript",
    "and never its history, it carries no message list and no message count, and it does not",
    "say what that session is doing — so do not use it to fetch context.",
    "This is a single check, not a waiting loop: which of those states it is in (or that it",
    "is not there any more) is a fact about this moment only, and it does not tell me when",
    "anything will happen. Do not poll.",
    "Use it when I need a snapshot — especially for a session I did not create: its answers go",
    "to the session that created it, so they never reach me on their own and this check is the",
    "only way I can see what it said. For a session I created, its answers arrive by themselves",
    "and this check adds nothing to them.",
    "If I no longer remember the `sessionId`, the `label` returned by create_session is what",
    "identifies the session — it comes back in the answer, so I can tell them apart.",
  ].join(" ");
  readonly parameters = {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "The sessionId returned by create_session (that is the peer session's own id)",
      },
    },
    required: ["sessionId"],
    additionalProperties: false,
  };

  constructor(private readonly sessions: Sessions) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    // 发起方不参与判断：投递与观测都不看关系（`ctx` 只用来让签名与其他三把一致）
    void ctx;
    const status = await this.sessions.statusOf(requiredText(input, "sessionId"));
    // 两种形状原样转给模型：找不到就是 `found: false` + `status: null`，不挤成一个状态值
    if (!status.found) return json({ found: false, status: null, hint: NOT_FOUND_HINT });
    // 有这一段就给四样：忙不忙、还活不活着、那个名字、最近一句的摘要（`null` = 还没说过话）。
    // 消息数组 / 条数 / 历史一概不带：需求要的就是「忙不忙 + 最近一句摘要」。
    return json({
      found: true,
      status: status.status,
      alive: status.alive,
      label: status.label,
      lastMessage: status.lastMessage,
      hint: statusHint(status.status, status.alive),
    });
  }
}

class PostMessageTool implements Tool {
  readonly name = POST_MESSAGE_TOOL;
  readonly description = [
    "Post a message to another session (one created by create_session, or any session I know",
    "the id of) — it is how I talk to that side instead of opening a new one.",
    "Posting does not depend on how the two of us are related, but whether an answer comes",
    "back does, and the two cases are not the same:",
    "A session I created answers me on its own — every reply it gives is delivered to me as a",
    "message from it; I do not have to ask for that and nothing needs polling.",
    "A session I did not create answers the session that created it, not me: nothing comes",
    "back to me on its own. If I need a reply, I must say so in the message itself and ask it",
    "to post back to me — only then does it know I am waiting, and it still may not reply.",
    "The call returns whether the message was taken, plus whether that session is one I",
    "created (that is what decides whether its answers reach me). It does not wait for anything",
    "and it does not come back later.",
    "If I no longer remember the `sessionId`, the `label` returned by create_session is how I",
    "identify that session.",
  ].join(" ");
  readonly parameters = {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "The sessionId returned by create_session (that is the peer session's own id)",
      },
      content: {
        type: "string",
        description:
          "What to say to that side. Write it as a self-contained instruction: it cannot see " +
          "this session, it only has its own history.",
      },
    },
    required: ["sessionId", "content"],
    additionalProperties: false,
  };

  constructor(private readonly sessions: Sessions) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const sent = await this.sessions.post({
      // 署名要用一个能说话的身份，而不是「谁在调」这句话本身
      from: callerOf(ctx, POST_MESSAGE_TOOL),
      to: requiredText(input, "sessionId"),
      content: requiredText(input, "content"),
    });

    // 结构化拒绝：模型能按字段分支，不用去读自由文本
    if (!sent.ok) return json({ rejected: sent.reason, hint: SEND_REJECT_HINTS[sent.reason] });
    // 两支的差别不是措辞：一支是「它会自己回来」，另一支是「不会」—— 后者不说清，模型会干等
    return json({
      accepted: true,
      owned: sent.owned,
      hint: sent.owned ? SEND_ACCEPTED_OWNED_HINT : SEND_ACCEPTED_UNOWNED_HINT,
    });
  }
}

class WakeSessionTool implements Tool {
  readonly name = WAKE_SESSION_TOOL;
  readonly description = [
    "Give a session its agent back. That is the case `read_session_status` reports as",
    "`found: true` with `alive: false` — after a host restart, every session is in it.",
    "Waking changes nothing else: the session row, its history and its inbox stay as they were.",
    "It is idempotent: a session that already has an agent is not restarted.",
    "Pass `message` when there is something for it to do — an agent with nothing to do goes idle",
    "immediately, so a wake alone only makes the session addressable again for later",
    "`post_message` calls.",
    "The answer carries the `label` and whether the message was taken. If there is no such",
    "session the answer is `found: false`. Do not poll afterwards: one wake is enough, and how",
    "its answers reach me is the same question `post_message` answers.",
  ].join(" ");
  readonly parameters = {
    type: "object",
    properties: {
      sessionId: { type: "string", description: "The sessionId of the session to wake" },
      message: {
        type: "string",
        description:
          "Optional: one message to hand it once the agent is up. Write it as a self-contained " +
          "instruction, the same way post_message asks for it.",
      },
    },
    required: ["sessionId"],
    additionalProperties: false,
  };

  constructor(private readonly sessions: Sessions) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const woken = await this.sessions.wakeForPeer({
      from: callerOf(ctx, WAKE_SESSION_TOOL),
      sessionId: requiredText(input, "sessionId"),
      ...optionalText("message", input),
    });

    if (!woken.found) return json({ found: false, hint: NOT_FOUND_HINT });
    // 装不起来：与会话行不在分开说 —— 那一段还在，只是装配那一趟没成
    if ("reason" in woken) {
      return json({
        found: true,
        label: woken.label,
        rejected: woken.reason,
        delivered: false,
        hint: WAKE_REJECT_HINTS[woken.reason],
      });
    }
    return json({
      found: true,
      label: woken.label,
      delivered: woken.delivered,
      hint: woken.delivered ? WAKE_DELIVERED_HINT : WAKE_ONLY_HINT,
    });
  }
}

/** 交回给模型的那一份：内核只把工具结果当正文，形状由这一层自己序列化 */
function json(value: unknown): string {
  return JSON.stringify(value);
}

/** 必填的一句：不是字符串时按字面转（模型偶尔给数字），缺了就是空串，由会话域判它在不在 */
function requiredText(input: unknown, key: string): string {
  if (typeof input !== "object" || input === null) return "";
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : value === undefined ? "" : String(value);
}

/**
 * 可选的字符串参数：空串与非字符串都当作「没给」，不往会话域里塞一个假值
 * （`agentId: ""` 会被当成一个指名了但查不到的定义）。
 */
function optionalText<K extends string>(key: K, input: unknown): Partial<Record<K, string>> {
  if (typeof input !== "object" || input === null) return {};
  const value = (input as Record<string, unknown>)[key];
  if (typeof value !== "string" || value.length === 0) return {};
  return { [key]: value } as Partial<Record<K, string>>;
}
