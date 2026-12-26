import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import type { Sessions } from "../session/Sessions.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
  type PeerSessionActivity,
  type PeerSessionRejectReason,
  type PeerSessionSendRejectReason,
  type PeerSessionWakeRejectReason,
} from "../session/peers/names.js";

const OWNED_REPLY_HINT =
  "I created that session, so its answer comes back to me on its own: when it answers, that answer " +
  "is delivered to me as a message from it — the host delivers it, so nothing is owed by that " +
  "session and there is nothing to poll.";

const UNOWNED_REPLY_HINT =
  "I did not create that session, so nothing comes back to me on its own: its answers go to the " +
  "session that created it, not to whoever posted. When I need to know what it said, " +
  "`read_session_status` is how I look (a single check, not a waiting loop). If I need a reply I " +
  "have to ask for one in the message itself and ask it to post back to me — only then does it " +
  "know I am waiting, and even then it may decide not to.";

const LABEL_HINT =
  "Keep `label` next to `sessionId`: if I forget the id later, `label` is how I name this session.";

const REJECT_HINTS: Record<PeerSessionRejectReason, string> = {
  model_unresolved:
    "No model could be resolved for that session (no session override, no modelId on the agent " +
    "definition, no global default model). Pass `modelId`, or pass an `agentId` that has a model " +
    "bound.",
  "no-caller":
    "This session of mine is no longer in the session list (it was deleted), so there is no " +
    "workspace to open a new session in. Do the work here instead.",
  agent_missing:
    "There is no agent definition with that id: the `agentId` description of this tool lists the " +
    "agents available right now. Pick one of them, or leave `agentId` null to keep this session's agent.",
  workspace_missing:
    "That `cwd` is not an existing directory, so no workspace could be opened for it. Pass an " +
    "existing directory, or leave `cwd` null to use this session's workspace.",
};

const WAKE_REJECT_HINTS: Record<PeerSessionWakeRejectReason, string> = {
  model_unresolved:
    "That session is still there but no agent could be given back to it: no model could be " +
    "resolved for it (no model override on the session, no modelId on its agent definition, no " +
    "global default model), so waking it again changes nothing. Nothing was delivered.",
};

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

const EXCERPT_HINT =
  "`lastMessage` in this answer is only the beginning of the last thing it said (cut at 300 " +
  "characters), and it is all I get: never that session's full transcript, never its history, " +
  "no message count — do not use this answer to fetch context.";

const ROUTING_HINT =
  "Its answers go to the session that created it, not to whoever asks: if that is me they arrive " +
  "on their own, and if it is not, this check is how I see what it said (it may also post a " +
  "message of its own — that is its decision, not something I can count on).";

const NOW_ONLY_HINT =
  "This is a single check, not a waiting loop: which of those states it is in (or that it is " +
  "not there any more) is a fact about this moment only, and it does not tell me when anything " +
  "will happen. Do not poll it.";

function acceptedHint(owned: boolean): string {
  const reply = owned ? OWNED_REPLY_HINT : UNOWNED_REPLY_HINT;
  return (
    "Accepted: the message is in that session's inbox now. That is all this call confirms — " +
    `whether or when it acts on the message is not promised. ${reply} ${LABEL_HINT}`
  );
}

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

const NOT_FOUND_HINT =
  "There is no record of that session any more: it was deleted. No answer will arrive there. " +
  "If I only remember the `label`, that session can no longer be looked up by it.";

const WAKE_DELIVERED_HINT =
  "It is up and the message was taken, so it has work in hand now. Whether an answer reaches " +
  "me on its own is the question `post_message` answers — it does when that session is one I " +
  "created, and it does not otherwise. Nothing is owed here beyond the wake.";

const WAKE_ONLY_HINT =
  "It is up with nothing in hand, so it will be idle right away. That was the point — the session " +
  "is addressable again, and later post_message calls will reach it instead of failing with " +
  "`dead`.";

export type PeerSessionToolsDeps = Pick<App, "sessions" | "agents" | "models">;

export function createPeerSessionTools(app: PeerSessionToolsDeps): Tool[] {
  return [
    new CreateSessionTool(app),
    new ReadSessionStatusTool(app.sessions),
    new PostMessageTool(app.sessions),
    new WakeSessionTool(app.sessions),
  ];
}

function callerOf(ctx: ToolCallContext, tool: string, t: Translator): string {
  const caller = ctx.sessionId;
  if (caller === undefined || caller === "") {
    throw new Error(
      t(
        "无法使用「{tool}」：该 agent 不属于任何会话（被作为工具派出的 agent，通过调用它的会话通信）",
        { tool },
      ),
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
    "Creating is not limited by level either: a session I created can open sessions of its own,",
    "as deep as the work needs — and posting a message is not limited the same way, any session",
    "may post a message to any other.",
    "By default the new session works in this session's workspace; pass `cwd` to work in another",
    "directory (an existing workspace for it is reused, otherwise one is created).",
    "Remember the returned `label` as well as `sessionId`: in a long session I may no",
    "longer recall the id, and the label is how I refer to this session.",
  ].join(" ");
  get parameters(): AgentNS.ToolParameters {
    return {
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
          description: agentIdDescription(this.app),
          enum: agentIdChoices(this.app),
        },
        modelId: {
          type: ["string", "null"],
          description:
            "Model id for the new session (null means the usual resolution: session " +
            "> agent definition > global default)",
          enum: modelIdChoices(this.app),
        },
        label: {
          type: ["string", "null"],
          description:
            'Short readable name for this session (null means no label, e.g. "run the tests"). It is what ' +
            "read_session_status shows and what I use to refer to it later.",
        },
        cwd: {
          type: ["string", "null"],
          description:
            "Working directory for the new session (null means the workspace of this session). " +
            "Must be an existing directory: an existing workspace for that directory is reused, " +
            "otherwise one is created.",
        },
      },
      required: ["prompt", "agentId", "modelId", "label"],
      additionalProperties: false,
    };
  }

  constructor(private readonly app: PeerSessionToolsDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const created = await this.app.sessions.openPeerSession({
      from: ctx.sessionId ?? "",
      prompt: requiredText(input, "prompt"),
      ...optionalText("agentId", input),
      ...optionalText("modelId", input),
      ...optionalText("label", input),
      ...optionalText("cwd", input),
    });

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
    void ctx;
    const status = await this.sessions.statusOf(requiredText(input, "sessionId"));

    if (!status.found) return json({ found: false, status: null, hint: NOT_FOUND_HINT });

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
      from: callerOf(ctx, POST_MESSAGE_TOOL, this.sessions.t),
      to: requiredText(input, "sessionId"),
      content: requiredText(input, "content"),
    });

    if (!sent.ok) return json({ rejected: sent.reason, hint: SEND_REJECT_HINTS[sent.reason] });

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
      from: callerOf(ctx, WAKE_SESSION_TOOL, this.sessions.t),
      sessionId: requiredText(input, "sessionId"),
      ...optionalText("message", input),
    });

    if (!woken.found) return json({ found: false, hint: NOT_FOUND_HINT });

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

function json(value: unknown): string {
  return JSON.stringify(value);
}

/** `agentId` 的可填值：当前已加载的 agent 定义 id（`list()` 的顺序，不重复），末位是 `null`。 */
function agentIdChoices(app: PeerSessionToolsDeps): (string | null)[] {
  const ids: string[] = [];
  for (const definition of app.agents.list()) {
    if (!ids.includes(definition.id)) ids.push(definition.id);
  }
  return [...ids, null];
}

function agentIdDescription(app: PeerSessionToolsDeps): string {
  const documents = app.agents.documents();
  const descriptionOf = new Map(
    documents.map((document) => [String(document.id), document.description] as const),
  );
  const lines = app.agents.list().map((definition) => {
    const raw = descriptionOf.get(definition.id);
    const description = typeof raw === "string" ? raw.trim() : "";
    return `  - ${definition.id}: ${description === "" ? "No description" : description}`;
  });
  const list = lines.length === 0 ? "  No Agents available" : lines.join("\n");
  return (
    "Agent (by id) that runs the new session (null means the agent of this session)" +
    `\n\nAgent descriptions:\n${list}`
  );
}

/** `modelId` 的可填值：当前文本模型 id（`textModels()` 的顺序，不重复），末位是 `null`。 */
function modelIdChoices(app: PeerSessionToolsDeps): (string | null)[] {
  const ids: string[] = [];
  for (const model of app.models.textModels()) {
    if (!ids.includes(model.id)) ids.push(model.id);
  }
  return [...ids, null];
}

function requiredText(input: unknown, key: string): string {
  if (typeof input !== "object" || input === null) return "";
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : value === undefined ? "" : String(value);
}

function optionalText<K extends string>(key: K, input: unknown): Partial<Record<K, string>> {
  if (typeof input !== "object" || input === null) return {};
  const value = (input as Record<string, unknown>)[key];
  if (typeof value !== "string" || value.length === 0) return {};
  return { [key]: value } as Partial<Record<K, string>>;
}
