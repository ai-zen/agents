import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import type { Sessions } from "../session/Sessions.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  UPDATE_SESSION_TOOL,
  WAKE_SESSION_TOOL,
  type PeerSessionActivity,
  type PeerSessionRejectReason,
  type PeerSessionSendRejectReason,
  type PeerSessionUpdateRejectReason,
  type PeerSessionWakeRejectReason,
} from "../session/peers/names.js";

const OWNED_REPLY_HINT =
  "I created that session, so its answer comes back to me on its own: when it answers, that answer " +
  "is delivered to me as a message from it — the host delivers it, so nothing is owed by that " +
  "session and there is nothing to poll. While someone is attending that session directly, its " +
  "answers stay there instead and are not delivered to me.";

const UNOWNED_REPLY_HINT =
  "I did not create that session, so nothing comes back to me on its own: its answers go to the " +
  "session that created it, not to whoever posted. When I need to know what it said, " +
  "`read_session_status` is how I look (a single check, not a waiting loop). If I need a reply I " +
  "have to ask for one in the message itself and ask it to post back to me — only then does it " +
  "know I am waiting, and even then it may decide not to.";

const LABEL_HINT =
  "Keep `label` next to `session_id`: if I forget the id later, `label` is how I name this session.";

const REJECT_HINTS: Record<PeerSessionRejectReason, string> = {
  "model-unresolved":
    "No model could be resolved for that session (no model_id on the agent definition, no global " +
    "default model). Pass an `agent_id` that has a model bound.",
  "no-caller":
    "This session of mine is no longer in the session list (it was deleted), so there is no " +
    "workspace to open a new session in. Do the work here instead.",
  "agent-missing":
    "There is no agent definition with that id: the `agent_id` description of this tool lists the " +
    "agents available right now. Pick one of them, or leave `agent_id` null to keep this session's agent.",
  "workspace-missing":
    "That `cwd` is not an existing directory, so no workspace could be opened for it. Pass an " +
    "existing directory, or leave `cwd` null to use this session's workspace.",
};

const WAKE_REJECT_HINTS: Record<PeerSessionWakeRejectReason, string> = {
  "model-unresolved":
    "That session is still there but no agent could be given back to it: no model could be " +
    "resolved for it (no model override on the session, no model_id on its agent definition, no " +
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
  "on their own (unless someone is attending that session directly), and if it is not, this check " +
  "is how I see what it said (it may also post a message of its own — that is its decision, not " +
  "something I can count on).";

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
  "created (and nobody is attending it directly), and it does not otherwise. Nothing is owed here " +
  "beyond the wake.";

const UPDATE_REJECT_HINTS: Record<PeerSessionUpdateRejectReason, string> = {
  "nothing-to-update":
    "Neither `name` nor `lineage` was given, so nothing changed. Give at least one of them.",
  "lineage-self":
    "That is the session itself: a session cannot be its own parent. Nothing changed.",
  "lineage-missing":
    "There is no such session to become the parent: no record of that id, so nothing changed.",
  "lineage-cycle":
    "That session is below this one already (it is its child, or a child of its child), so making it the parent would close a loop of parents. Nothing changed.",
};

const UPDATE_HINT =
  "`name` is the session's name: what the session list shows and what `read_session_status` returns as `label`; it is marked as user-chosen, so automatic naming does not overwrite it. Nothing else about the session changed — its history, tools, agent, workspace and automatic handoff switch stay as they were.";

function lineageHint(lineage: string | null): string {
  if (lineage === null) {
    return "It is now a main session: its answers stay with it instead of going to a parent on their own, and it is no longer reclaimed automatically.";
  }
  return (
    `Its parent is now "${lineage}": when it goes idle and nobody is attending it, its answer ` +
    "is delivered to that session, and `post_message` from that session counts as owned."
  );
}

const WAKE_ONLY_HINT =
  "It is up with nothing in hand, so it will be idle right away. That was the point — the session " +
  "is addressable again, and later post_message calls will reach it instead of failing with " +
  "`dead`.";

export type PeerSessionToolsDeps = Pick<App, "sessions" | "agents">;

export function createPeerSessionTools(app: PeerSessionToolsDeps): Tool[] {
  return [
    new CreateSessionTool(app),
    new ReadSessionStatusTool(app.sessions),
    new PostMessageTool(app.sessions),
    new WakeSessionTool(app.sessions),
    new UpdateSessionTool(app.sessions),
  ];
}

function callerOf(ctx: ToolCallContext, tool: string, t: Translator): string {
  const caller = ctx.session_id;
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
    "poll — and nothing it has to remember to do. While someone is attending that session",
    "directly, its answers stay there instead and are not delivered to me.",
    "Posting to a session I did not create is the other case: its answers go to the session that",
    "created it, not to me.",
    "Creating is not limited by level either: a session I created can open sessions of its own,",
    "as deep as the work needs — and posting a message is not limited the same way, any session",
    "may post a message to any other.",
    "By default the new session works in this session's workspace; pass `cwd` to work in another",
    "directory (an existing workspace for it is reused, otherwise one is created).",
    "Remember the returned `label` as well as `session_id`: in a long session I may no",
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
        agent_id: {
          type: ["string", "null"],
          description: agentIdDescription(this.app),
          enum: agentIdChoices(this.app),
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
      required: ["prompt", "agent_id", "label"],
      additionalProperties: false,
    };
  }

  constructor(private readonly app: PeerSessionToolsDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const created = await this.app.sessions.openPeerSession({
      from: ctx.session_id ?? "",
      prompt: requiredText(input, "prompt"),
      ...optionalText("agent_id", input),
      ...optionalText("label", input),
      ...optionalText("cwd", input),
    });

    if (!created.ok) {
      return json({ rejected: created.reason, hint: created.hint ?? REJECT_HINTS[created.reason] });
    }
    return json({
      session_id: created.session_id,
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
    "unless someone is attending it directly — then they stay there and this check is how I see",
    "them; otherwise this check adds nothing to them.",
    "If I no longer remember the `session_id`, the `label` returned by create_session is what",
    "identifies the session — it comes back in the answer, so I can tell them apart.",
  ].join(" ");
  readonly parameters = {
    type: "object",
    properties: {
      session_id: {
        type: "string",
        description:
          "The session_id returned by create_session (that is the peer session's own id)",
      },
    },
    required: ["session_id"],
    additionalProperties: false,
  };

  constructor(private readonly sessions: Sessions) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    void ctx;
    const status = await this.sessions.statusOf(requiredText(input, "session_id"));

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
    "If I no longer remember the `session_id`, the `label` returned by create_session is how I",
    "identify that session.",
  ].join(" ");
  readonly parameters = {
    type: "object",
    properties: {
      session_id: {
        type: "string",
        description:
          "The session_id returned by create_session (that is the peer session's own id)",
      },
      content: {
        type: "string",
        description:
          "What to say to that side. Write it as a self-contained instruction: it cannot see " +
          "this session, it only has its own history.",
      },
    },
    required: ["session_id", "content"],
    additionalProperties: false,
  };

  constructor(private readonly sessions: Sessions) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const sent = await this.sessions.post({
      from: callerOf(ctx, POST_MESSAGE_TOOL, this.sessions.t),
      to: requiredText(input, "session_id"),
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
      session_id: { type: "string", description: "The session_id of the session to wake" },
      message: {
        type: "string",
        description:
          "Optional: one message to hand it once the agent is up. Write it as a self-contained " +
          "instruction, the same way post_message asks for it.",
      },
    },
    required: ["session_id"],
    additionalProperties: false,
  };

  constructor(private readonly sessions: Sessions) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const woken = await this.sessions.wakeForPeer({
      from: callerOf(ctx, WAKE_SESSION_TOOL, this.sessions.t),
      session_id: requiredText(input, "session_id"),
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

class UpdateSessionTool implements Tool {
  readonly name = UPDATE_SESSION_TOOL;
  readonly description = [
    "Change a session's name or its lineage (its parent). Any session may be updated as long as I",
    "know its `session_id` — it does not have to be one I created.",
    "`name` is what the session list shows and what `read_session_status` returns as `label`;",
    "writing it marks the name as user-chosen, so automatic naming does not overwrite it.",
    "`lineage` is the session's parent — the session it was created from. Setting it to another",
    "session's id makes that session its parent: from then on its answers are delivered to the new",
    "parent when it goes idle and nobody is attending it, and `post_message` from the new parent",
    "counts as owned. Passing null promotes it to a main session: its answers stay with it and go",
    "nowhere on their own, and it is no longer reclaimed automatically.",
    "Leave a field out to keep it as it is; `name` or `lineage` must be given, at least one of them.",
    "`lineage` has to be an existing session, must not be this session itself, and must not be one",
    "of its own descendants (that would close a loop of parents).",
    "Nothing else about the session changes: its history, tools, agent, workspace and automatic",
    "handoff switch stay as they were.",
  ].join(" ");
  readonly parameters = {
    type: "object",
    properties: {
      session_id: {
        type: "string",
        description: "The session_id of the session to update",
      },
      name: {
        type: "string",
        description:
          "New name for that session (the label shown in the session list); leave it out to keep the current name",
      },
      lineage: {
        type: ["string", "null"],
        description:
          "New parent session id, or null to promote it to a main session; leave it out to keep the current parent",
      },
    },
    required: ["session_id"],
    additionalProperties: false,
  };

  constructor(private readonly sessions: Sessions) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    void ctx;
    const session_id = requiredText(input, "session_id");
    const lineage = optionalLineage(input);
    const updated = await this.sessions.updateForPeer({
      session_id,
      ...optionalText("name", input),
      ...lineage,
    });

    if (!updated.found) return json({ found: false, hint: NOT_FOUND_HINT });

    if (!updated.ok) {
      return json({
        found: true,
        rejected: updated.reason,
        hint: UPDATE_REJECT_HINTS[updated.reason],
      });
    }

    const notes: string[] = [];
    if (lineage.lineage !== undefined) notes.push(lineageHint(updated.lineage));
    notes.push(UPDATE_HINT);
    return json({
      found: true,
      name: updated.name,
      lineage: updated.lineage,
      hint: notes.join(" "),
    });
  }
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

/** `agent_id` 的可填值：当前已加载的 agent 定义 id（`list()` 的顺序，不重复），末位是 `null`。 */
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

function optionalLineage(input: unknown): { lineage?: string | null } {
  if (typeof input !== "object" || input === null) return {};
  const value = (input as Record<string, unknown>).lineage;
  if (value === null) return { lineage: null };
  if (typeof value === "string" && value.length > 0) return { lineage: value };
  return {};
}
