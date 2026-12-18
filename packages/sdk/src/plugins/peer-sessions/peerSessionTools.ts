/**
 * PeerSession（对等会话）的四个工具 —— 直接把模型的话翻成会话域的动作。
 *
 * 旧版这一层要经过一个端口（`PeerSessionPort`），因为那时 SDK 不认识会话；新树里会话就在 SDK
 * （`App.sessions`），所以四把工具直接调 {@link Sessions}，中间不加端口：端口那一层只是「SDK 认不
 * 认识会话」这个问题的一个补丁，问题没了，补丁也该没。
 *
 * ## 回答回给创建它的那段会话（投给别的会话不会）
 *
 * 谁开的会话，回答就回给谁：一段子会话每说完一段话，会话域把这一轮那条回答投给创建它的那段会话
 * （`Sessions` 里那处 `idle` 订阅，`Sessions.reportAnswer`），不看这句回答本来是回谁的。于是
 * 「对方记得汇报」不再是加在它身上的一个要求 —— 它记不记得，都影响不了这一句送不送得到。收件人是
 * 它的创建者；最上面那段会话没有创建者，它的收件人是人（屏幕）。
 *
 * 反方向没有这层保证：`post_message` 投给一段**不是自己开的**会话时，回答不会回到发件人那里
 * （它回的是它自己的上级）。要回音，发件人必须在正文里明说、请它自己 `post_message` 回来 ——
 * 而「可能」就是全部，这一层不承诺任何未来。
 *
 * 两种情形**必须分别写**（`OWNED_REPLY_HINT` / `UNOWNED_REPLY_HINT`）：模型只能按自己读到的那
 * 一句定「要不要去问」。写成一概「会回来」，投给别人的时候它就干等；写成一概「不会回来」，
 * 自己开的会话就不停地轮询。两边都是它**读到的内容**决定的，不是它记得的东西决定的。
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
 * 而未来只能靠观测（`read_session_status`）与它自己送回来的话去读。「它答了之后那条回答会投回
 * 我这里」是已经成立的事实（见上一节），「它会答」「一定会有回音」不是，两件事不许写成一件事。
 *
 * ## 投递不看关系
 *
 * 谁都能给谁投：`post_message` 只问「目标在不在、活不活」，不问双方的会话是什么关系。平级之间
 * 能不能互发、发了对方理不理，靠的是 agent 自己的知识（它在提示里就知道自己跟谁在说话），
 * 不是一道校验。只有创建还有「只限一层」这条产品限制，而它落在**装配**上：由别的会话开出来的
 * 会话，手上根本没有 `create_session` 这把工具（见 `workspace/Assembly.ts` 的 `EXCLUDED.child`）。
 * 模型手上没有那把工具就不会去试，因此这里不判血缘、也不回 `depth_exceeded`。
 *
 * ## 名字与类型的出处
 *
 * 四个名字与会话域答复的形状在 `session/peers/names.ts`：核心要读它们（装配按名字摘，`Sessions`
 * 按类型答），而核心不许 import 插件，所以那两样留在会话域。这一份是**实现** —— 四把工具本身，
 * 住在 `plugins/peer-sessions/`：不装这一颗插件的宿主带不上它们。插件 import 核心是允许的，
 * 所以这里从 `../../session/peers/names.js` 取名字与类型。
 */
import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { Sessions } from "../../modules/session/Sessions.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
  type PeerSessionActivity,
  type PeerSessionRejectReason,
  type PeerSessionSendRejectReason,
  type PeerSessionWakeRejectReason,
} from "../../modules/session/peers/names.js";

/**
 * 「回音会自己回来」那半句 —— 那一段是**我创建的**（它的 `lineage` 指向我）。
 *
 * 说的是已经成立的那一件事：它答完之后，这一轮那条回答由宿主投回我这里（`Sessions.reportAnswer`
 * 在 `idle` 那一拍做的那一次投递）。**不写「它会答」「它会回」**：那是它对未来的选择，这一次调用
 * 定不下。它替掉的是那句「它有话会自己 post_message 回来」—— 那句把一个义务压在对方身上，而对方
 * 既不知道、也没有被提醒过；路径由宿主保证之后，我这边要做的只有「别去问」。
 */
const OWNED_REPLY_HINT =
  "I created that session, so its answer comes back to me on its own: when it answers, that answer " +
  "is delivered to me as a message from it — the host delivers it, so nothing is owed by that " +
  "session and there is nothing to poll.";

/**
 * 「回音不会自己回来」那半句 —— 那一段**不是我创建的**。
 *
 * 这一句必须说满三层，缺一层就会出错：不回来（别等）、想让它回来就要在正文里明说、说了也不保证。
 * 只写前两层，模型会把「我说了请回话」当成契约；只写最后一层，它连问都不问。还要把「它说了什么」
 * 的来路给出来（`read_session_status` 看一次）：不给，模型只剩轮询这一条路。
 */
const UNOWNED_REPLY_HINT =
  "I did not create that session, so nothing comes back to me on its own: its answers go to the " +
  "session that created it, not to whoever posted. When I need to know what it said, " +
  "`read_session_status` is how I look (a single check, not a waiting loop). If I need a reply I " +
  "have to ask for one in the message itself and ask it to post back to me — only then does it " +
  "know I am waiting, and even then it may decide not to.";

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
  "Its answers go to the session that created it, not to whoever asks: if that is me they arrive " +
  "on their own, and if it is not, this check is how I see what it said (it may also post a " +
  "message of its own — that is its decision, not something I can count on).";

/** 「这一问只是此刻」那半句：它是观测，不是等待 */
const NOW_ONLY_HINT =
  "This is a single check, not a waiting loop: which of those states it is in (or that it is " +
  "not there any more) is a fact about this moment only, and it does not tell me when anything " +
  "will happen. Do not poll it.";

/**
 * 「收下了」那段话：投给一段我开的会话，与投给别人开的，差别只在「回音怎么回来」那一句。
 *
 * 两支都说清当场定得下的事 —— 进了那边的 inbox，而「投递成功不等于会被处理」（它忙不忙、什么时候
 * 取走、取走之后会做什么，都不是这一次调用能定下的）；不写「它现在在忙 / 会把它叫起来」，那是对
 * 未来的断言。
 */
function acceptedHint(owned: boolean): string {
  const reply = owned ? OWNED_REPLY_HINT : UNOWNED_REPLY_HINT;
  return (
    "Accepted: the message is in that session's inbox now. That is all this call confirms — " +
    `whether or when it acts on the message is not promised. ${reply} ${LABEL_HINT}`
  );
}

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

/** 那句交接语投进去了：它现在有事干；回音那一半与 `post_message` 同一套 */
const WAKE_DELIVERED_HINT =
  "It is up and the message was taken, so it has work in hand now. Whether an answer reaches " +
  "me on its own is the question `post_message` answers — it does when that session is one I " +
  "created, and it does not otherwise. Nothing is owed here beyond the wake.";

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
    "When it answers, that answer reaches me on its own: I created this session, so every answer",
    "it gives is delivered to me as a message from it. There is nothing to watch and nothing to",
    "poll — and nothing it has to remember to do.",
    "Posting to a session I did not create is the other case: its answers go to the session that",
    "created it, not to me.",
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
    "A session I created answers me on its own — when it answers, that answer is delivered to me",
    "as a message from it; I do not have to ask for that and nothing needs polling.",
    "A session I did not create answers the session that created it, not me: nothing comes back",
    "to me on its own. If I need a reply, I must say so in the message itself and ask it to post",
    "back to me — only then does it know I am waiting, and it still may not reply.",
    "The call returns whether the message was taken, plus whether that session is one I created",
    "(that is what decides whether its answers reach me). That is all it confirms: whether or when",
    "it acts on the message is not promised. It does not wait for anything and it does not come",
    "back later.",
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
    // 两支的差别不是措词：一支是「它答了之后那条回答会投回来」，另一支是「不会」—— 后者不说清，
    // 模型会干等；前者不说清，它会轮询
    return json({ accepted: true, owned: sent.owned, hint: acceptedHint(sent.owned) });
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
    "its answers reach me is the same question `post_message` answers — its answers reach me on",
    "their own when I created that session, and they do not when I did not.",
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
