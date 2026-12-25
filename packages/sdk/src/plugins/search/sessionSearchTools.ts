import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { numberArg, objectArg, stringArg } from "../builtin-tools/args.js";
import { guardOutput, headTailPreview, type GuardDumpFile } from "../builtin-tools/outputGuard.js";
import type { MessageRow } from "../../store/Store.js";
import { FIND_SESSION_CONTENT_TOOL, READ_SESSION_CONTENT_TOOL } from "./names.js";
import type { MessageSearchScope } from "./records.js";

const DEFAULT_FIND_LIMIT = 8;
const MAX_FIND_LIMIT = 20;
const DEFAULT_CONTEXT = 2;
const MAX_CONTEXT = 10;

export type SessionSearchDeps = Pick<
  App,
  "search" | "sessions" | "store" | "settings" | "translator"
>;

export function createSessionSearchTools(app: SessionSearchDeps): Tool[] {
  return [new FindSessionContentTool(app), new ReadSessionContentTool(app)];
}

interface Rejection {
  readonly rejected: string;
  readonly hint: string;
}

function rejected(reason: string, hint: string): string {
  const body: Rejection = { rejected: reason, hint };
  return JSON.stringify(body);
}

function callerRowOf(app: SessionSearchDeps, ctx: ToolCallContext, tool: string) {
  const id = ctx.sessionId;
  if (id === undefined || id === "") {
    throw new Error(app.translator.t("无法使用「{tool}」：该 agent 不属于任何会话", { tool }));
  }
  const row = app.sessions.row(id);
  if (row === undefined) {
    throw new Error(
      app.translator.t("无法使用「{tool}」：调用它的会话「{sessionId}」已不存在", {
        tool,
        sessionId: id,
      }),
    );
  }
  return row;
}

function lineageOf(
  app: SessionSearchDeps,
  caller: { readonly id: string; readonly handoffFrom?: string | null },
): string[] {
  const ids: string[] = [caller.id];
  const seen = new Set(ids);
  let next = caller.handoffFrom ?? null;
  while (next !== null && !seen.has(next)) {
    const row = app.sessions.row(next);
    if (row === undefined) break;
    ids.push(next);
    seen.add(next);
    next = row.handoffFrom ?? null;
  }
  return ids;
}

function messageView(message: MessageRow): Record<string, unknown> {
  return {
    id: message.id,
    role: message.role,
    createdAt: message.createdAt,
    content: message.content ?? null,
  };
}

async function guardedResult(
  app: SessionSearchDeps,
  tool: string,
  ctx: ToolCallContext,
  payload: string,
): Promise<string> {
  const limit = app.settings.scoped({ cwd: ctx.cwd }).maxToolOutput;
  const guarded = await guardOutput({
    tool,
    content: payload,
    isOverLimit: (value) => value.length > limit,
    dump: (_dir, value): readonly GuardDumpFile[] => [{ name: "result.txt", content: value }],
    buildWarning: (warningCtx) =>
      JSON.stringify({
        outputTooLarge: true,
        warning:
          `Result too large: ${payload.length} characters, exceeding the limit of ${limit} ` +
          "characters. The full result has been written to disk (result.txt).",
        files: warningCtx.files,
        chars: payload.length,
        ...headTailPreview(payload),
      }),
  });
  return guarded;
}

class FindSessionContentTool implements Tool {
  readonly name = FIND_SESSION_CONTENT_TOOL;
  readonly description = [
    "Search the text of stored session messages — including the archived sessions an earlier",
    "handoff moved out of this context — and return short snippets with the session id and",
    "message id of each hit. The default scope is this workspace (every session in it, archived",
    "ones included); the lineage scope narrows it to this session and its archived handoff",
    "predecessors. Hidden system messages are not searchable. Results are newest first and",
    "capped by `limit`; when `truncated` is true there were more hits than `limit`.",
  ].join(" ");
  readonly parameters = {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Text to look for; empty or whitespace-only text matches nothing",
      },
      sessionId: {
        type: "string",
        description:
          "Optional: restrict the search to this one session. It has to lie inside the scope " +
          "chosen by `scope` (a session in this workspace, or one in this session's handoff " +
          "lineage), otherwise the call is refused.",
      },
      scope: {
        type: "string",
        enum: ["workspace", "lineage"],
        default: "workspace",
        description:
          'Search range: "workspace" (default) covers every session in this workspace, ' +
          'archived ones included; "lineage" covers only this session and the archived ' +
          "sessions that handoffs moved out of it.",
      },
      limit: {
        type: "number",
        default: DEFAULT_FIND_LIMIT,
        description: `Maximum number of hits (default ${DEFAULT_FIND_LIMIT}, at most ${MAX_FIND_LIMIT}).`,
      },
    },
    required: ["query"],
    additionalProperties: false,
  };

  constructor(private readonly app: SessionSearchDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args = objectArg(input);
    if (typeof args === "string") return args;

    const query = stringArg(args, "query");
    if (query === undefined || query.trim() === "") {
      return 'find_session_content expects "query" to be a non-empty string';
    }

    const scopeArg = args.scope;
    let scope: "workspace" | "lineage" = "workspace";
    if (scopeArg !== undefined) {
      if (scopeArg !== "workspace" && scopeArg !== "lineage") {
        return `find_session_content expects "scope" to be "workspace" or "lineage"; got ${JSON.stringify(scopeArg)}`;
      }
      scope = scopeArg;
    }

    const limitArg = args.limit;
    let limit = DEFAULT_FIND_LIMIT;
    if (limitArg !== undefined) {
      if (typeof limitArg !== "number" || !Number.isInteger(limitArg) || limitArg <= 0) {
        return `find_session_content expects "limit" to be a positive integer; got ${JSON.stringify(limitArg)}`;
      }
      if (limitArg > MAX_FIND_LIMIT) {
        return `find_session_content "limit" must be at most ${MAX_FIND_LIMIT} (got ${limitArg})`;
      }
      limit = limitArg;
    }

    const sessionIdArg = args.sessionId;
    if (sessionIdArg !== undefined && typeof sessionIdArg !== "string") {
      return `find_session_content expects "sessionId" to be a string; got ${JSON.stringify(sessionIdArg)}`;
    }

    const caller = callerRowOf(this.app, ctx, FIND_SESSION_CONTENT_TOOL);
    const lineage = scope === "lineage" ? lineageOf(this.app, caller) : undefined;

    let within: MessageSearchScope;
    if (sessionIdArg !== undefined) {
      const target = this.app.sessions.row(sessionIdArg);
      if (target === undefined) {
        return rejected("session-missing", `There is no session with id ${sessionIdArg}.`);
      }
      if (scope === "lineage") {
        if (lineage === undefined || !lineage.includes(target.id)) {
          return rejected(
            "out-of-scope",
            `Session ${target.id} is not in this session's handoff lineage; scope "lineage" ` +
              `covers only ${lineage?.join(", ") ?? ""}.`,
          );
        }
      } else if (target.workspaceId !== caller.workspaceId) {
        return rejected(
          "out-of-scope",
          `Session ${target.id} is not in this workspace; scope "workspace" covers only ` +
            `workspace ${caller.workspaceId}.`,
        );
      }
      within = { sessionId: target.id };
    } else if (scope === "lineage") {
      within = { sessionIds: lineage ?? [caller.id] };
    } else {
      within = { workspaceId: caller.workspaceId };
    }

    const found = this.app.search.messages(query, { within, limit: limit + 1 });
    const truncated = found.length > limit;
    const hits = (truncated ? found.slice(0, limit) : found).map((hit) => {
      const row = this.app.sessions.row(hit.sessionId);
      return {
        sessionId: hit.sessionId,
        sessionName: hit.sessionName,
        messageId: hit.messageId,
        role: hit.message.role,
        createdAt: hit.message.createdAt,
        archived: row?.archivedAt != null,
        snippet: hit.snippet,
      };
    });

    const payload = JSON.stringify(truncated ? { hits, truncated } : { hits });
    return await guardedResult(this.app, FIND_SESSION_CONTENT_TOOL, ctx, payload);
  }
}

class ReadSessionContentTool implements Tool {
  readonly name = READ_SESSION_CONTENT_TOOL;
  readonly description = [
    "Read one stored message of a session by its session id and message id, together with a",
    "few messages of context before and after it. Works for archived sessions left behind by",
    "a handoff and for hidden system messages that searches cannot find. The target session",
    "has to be in this workspace or in this session's handoff lineage, otherwise the call is",
    "refused. The text is returned as stored; oversized results are cut and reported.",
  ].join(" ");
  readonly parameters = {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Session that holds the message",
      },
      messageId: {
        type: "string",
        description: "Message id (from a search hit or from a session history listing)",
      },
      before: {
        type: "number",
        default: DEFAULT_CONTEXT,
        description: `Neighbouring messages before it (default ${DEFAULT_CONTEXT}, at most ${MAX_CONTEXT})`,
      },
      after: {
        type: "number",
        default: DEFAULT_CONTEXT,
        description: `Neighbouring messages after it (default ${DEFAULT_CONTEXT}, at most ${MAX_CONTEXT})`,
      },
    },
    required: ["sessionId", "messageId"],
    additionalProperties: false,
  };

  constructor(private readonly app: SessionSearchDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args = objectArg(input);
    if (typeof args === "string") return args;

    const sessionId = stringArg(args, "sessionId");
    if (sessionId === undefined || sessionId === "") {
      return 'read_session_content expects "sessionId" to be a non-empty string';
    }
    const messageId = stringArg(args, "messageId");
    if (messageId === undefined || messageId === "") {
      return 'read_session_content expects "messageId" to be a non-empty string';
    }

    const before = contextArg(args, "before");
    if (typeof before === "string") return before;
    const after = contextArg(args, "after");
    if (typeof after === "string") return after;

    const caller = callerRowOf(this.app, ctx, READ_SESSION_CONTENT_TOOL);
    const target = this.app.sessions.row(sessionId);
    if (target === undefined) {
      return rejected("session-missing", `There is no session with id ${sessionId}.`);
    }
    const allowed =
      target.workspaceId === caller.workspaceId || lineageOf(this.app, caller).includes(target.id);
    if (!allowed) {
      return rejected(
        "out-of-scope",
        `Session ${target.id} is neither in workspace ${caller.workspaceId} nor in this ` +
          "session's handoff lineage.",
      );
    }

    const window = this.app.store.sessionMessages.window(target.id, messageId, {
      before: before.value,
      after: after.value,
    });
    if (window === undefined) {
      return rejected(
        "message-missing",
        `Session ${target.id} has no message with id ${messageId}.`,
      );
    }
    const at = window.findIndex((one) => one.id === messageId);
    const center = window[at];
    if (center === undefined) {
      return rejected(
        "message-missing",
        `Session ${target.id} has no message with id ${messageId}.`,
      );
    }

    const payload = JSON.stringify({
      sessionId: target.id,
      sessionName: target.name,
      message: messageView(center),
      before: window.slice(0, at).map(messageView),
      after: window.slice(at + 1).map(messageView),
    });
    return await guardedResult(this.app, READ_SESSION_CONTENT_TOOL, ctx, payload);
  }
}

function contextArg(
  args: Record<string, unknown>,
  key: "before" | "after",
): { readonly value: number } | string {
  const raw = args[key];
  if (raw === undefined) return { value: DEFAULT_CONTEXT };
  const parsed = numberArg(args, key);
  if (parsed === undefined || !Number.isInteger(parsed) || parsed < 0) {
    return `read_session_content expects "${key}" to be a non-negative integer; got ${JSON.stringify(raw)}`;
  }
  if (parsed > MAX_CONTEXT) {
    return `read_session_content "${key}" must be at most ${MAX_CONTEXT} (got ${parsed})`;
  }
  return { value: parsed };
}
