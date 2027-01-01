import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import { json, nonEmptyString, requireCaller } from "../builtin-tools/args.js";
import type { Sessions } from "../session/Sessions.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  UPDATE_SESSION_TOOL,
  WAKE_SESSION_TOOL,
} from "../session/peers/names.js";
import {
  CREATE_SESSION_DESCRIPTION,
  LABEL_HINT,
  NOT_FOUND_HINT,
  OWNED_REPLY_HINT,
  POST_MESSAGE_DESCRIPTION,
  READ_SESSION_STATUS_DESCRIPTION,
  REJECT_HINTS,
  SEND_REJECT_HINTS,
  UPDATE_HINT,
  UPDATE_REJECT_HINTS,
  UPDATE_SESSION_DESCRIPTION,
  WAKE_DELIVERED_HINT,
  WAKE_ONLY_HINT,
  WAKE_REJECT_HINTS,
  WAKE_SESSION_DESCRIPTION,
  acceptedHint,
  lineageHint,
  statusHint,
} from "./hints.js";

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
  return requireCaller(
    ctx,
    tool,
    (name) =>
      new Error(
        t(
          'Cannot use "{tool}": this agent belongs to no session (an agent dispatched as a tool communicates through the session that called it)',
          { tool: name },
        ),
      ),
  );
}

class CreateSessionTool implements Tool {
  readonly name = CREATE_SESSION_TOOL;
  readonly description = CREATE_SESSION_DESCRIPTION;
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
  readonly description = READ_SESSION_STATUS_DESCRIPTION;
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
  readonly description = POST_MESSAGE_DESCRIPTION;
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
  readonly description = WAKE_SESSION_DESCRIPTION;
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
  readonly description = UPDATE_SESSION_DESCRIPTION;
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
  const value = nonEmptyString((input as Record<string, unknown>)[key]);
  if (value === undefined) return {};
  return { [key]: value } as Partial<Record<K, string>>;
}

function optionalLineage(input: unknown): { lineage?: string | null } {
  if (typeof input !== "object" || input === null) return {};
  const value = (input as Record<string, unknown>).lineage;
  if (value === null) return { lineage: null };
  const text = nonEmptyString(value);
  return text === undefined ? {} : { lineage: text };
}
