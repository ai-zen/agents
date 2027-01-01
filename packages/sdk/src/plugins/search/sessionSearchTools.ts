import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { ArgsTool, json, numberArg, requireCaller, stringArg } from "../builtin-tools/args.js";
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
  return json(body);
}

async function callerRowOf(app: SessionSearchDeps, ctx: ToolCallContext, tool: string) {
  const id = requireCaller(
    ctx,
    tool,
    (name) =>
      new Error(
        app.translator.t('Cannot use "{tool}": this agent does not belong to any session', {
          tool: name,
        }),
      ),
  );
  const row = await app.sessions.row(id);
  if (row === undefined) {
    throw new Error(
      app.translator.t(
        'Cannot use "{tool}": the session "{session_id}" that called it no longer exists',
        {
          tool,
          session_id: id,
        },
      ),
    );
  }
  return row;
}

async function lineageOf(
  app: SessionSearchDeps,
  caller: { readonly id: string; readonly handoff_from?: string | null },
): Promise<string[]> {
  const ids: string[] = [caller.id];
  const seen = new Set(ids);
  let next = caller.handoff_from ?? null;
  while (next !== null && !seen.has(next)) {
    const row = await app.sessions.row(next);
    if (row === undefined) break;
    ids.push(next);
    seen.add(next);
    next = row.handoff_from ?? null;
  }
  return ids;
}

function messageView(message: MessageRow): Record<string, unknown> {
  return {
    id: message.id,
    role: message.role,
    created_at: message.created_at,
    content: message.content ?? null,
  };
}

async function guardedResult(
  app: SessionSearchDeps,
  tool: string,
  ctx: ToolCallContext,
  payload: string,
): Promise<string> {
  const limit = app.settings.scoped({ cwd: ctx.cwd }).max_tool_output;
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

class FindSessionContentTool extends ArgsTool {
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
      session_id: {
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

  constructor(private readonly app: SessionSearchDeps) {
    super();
  }

  protected async run(
    args: Record<string, unknown>,
    ctx: ToolCallContext,
  ): Promise<AgentNS.ToolResult> {
    const parsed = parseFindArgs(args);
    if (typeof parsed === "string") return parsed;

    const caller = await callerRowOf(this.app, ctx, FIND_SESSION_CONTENT_TOOL);
    const within = await findWithin(this.app, caller, parsed.scope, parsed.sessionId);
    if (typeof within === "string") return within;

    const found = await this.app.search.messages(parsed.query, {
      within,
      limit: parsed.limit + 1,
    });
    const truncated = found.length > parsed.limit;
    const hits = await Promise.all(
      (truncated ? found.slice(0, parsed.limit) : found).map(async (hit) => {
        const row = await this.app.sessions.row(hit.session_id);
        return {
          session_id: hit.session_id,
          session_name: hit.session_name,
          message_id: hit.message_id,
          role: hit.message.role,
          created_at: hit.message.created_at,
          archived: row?.archived_at != null,
          snippet: hit.snippet,
        };
      }),
    );

    const payload = JSON.stringify(truncated ? { hits, truncated } : { hits });
    return await guardedResult(this.app, FIND_SESSION_CONTENT_TOOL, ctx, payload);
  }
}

interface FindArgs {
  readonly query: string;
  readonly scope: "workspace" | "lineage";
  readonly limit: number;
  readonly sessionId: string | undefined;
}

function parseFindArgs(args: Record<string, unknown>): FindArgs | string {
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

  const sessionId = args.session_id;
  if (sessionId !== undefined && typeof sessionId !== "string") {
    return `find_session_content expects "session_id" to be a string; got ${JSON.stringify(sessionId)}`;
  }

  return { query, scope, limit, sessionId };
}

async function findWithin(
  app: SessionSearchDeps,
  caller: {
    readonly id: string;
    readonly workspace_id: string;
    readonly handoff_from?: string | null;
  },
  scope: "workspace" | "lineage",
  sessionId: string | undefined,
): Promise<MessageSearchScope | string> {
  const lineage = scope === "lineage" ? await lineageOf(app, caller) : undefined;

  if (sessionId !== undefined) {
    const target = await app.sessions.row(sessionId);
    if (target === undefined) {
      return rejected("session-missing", `There is no session with id ${sessionId}.`);
    }
    if (scope === "lineage") {
      if (lineage === undefined || !lineage.includes(target.id)) {
        return rejected(
          "out-of-scope",
          `Session ${target.id} is not in this session's handoff lineage; scope "lineage" ` +
            `covers only ${lineage?.join(", ") ?? ""}.`,
        );
      }
    } else if (target.workspace_id !== caller.workspace_id) {
      return rejected(
        "out-of-scope",
        `Session ${target.id} is not in this workspace; scope "workspace" covers only ` +
          `workspace ${caller.workspace_id}.`,
      );
    }
    return { session_id: target.id };
  }
  if (scope === "lineage") return { session_ids: lineage ?? [caller.id] };
  return { workspace_id: caller.workspace_id };
}

class ReadSessionContentTool extends ArgsTool {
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
      session_id: {
        type: "string",
        description: "Session that holds the message",
      },
      message_id: {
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
    required: ["session_id", "message_id"],
    additionalProperties: false,
  };

  constructor(private readonly app: SessionSearchDeps) {
    super();
  }

  protected async run(
    args: Record<string, unknown>,
    ctx: ToolCallContext,
  ): Promise<AgentNS.ToolResult> {
    const session_id = stringArg(args, "session_id");
    if (session_id === undefined || session_id === "") {
      return 'read_session_content expects "session_id" to be a non-empty string';
    }
    const message_id = stringArg(args, "message_id");
    if (message_id === undefined || message_id === "") {
      return 'read_session_content expects "message_id" to be a non-empty string';
    }

    const before = contextArg(args, "before");
    if (typeof before === "string") return before;
    const after = contextArg(args, "after");
    if (typeof after === "string") return after;

    const caller = await callerRowOf(this.app, ctx, READ_SESSION_CONTENT_TOOL);
    const target = await this.app.sessions.row(session_id);
    if (target === undefined) {
      return rejected("session-missing", `There is no session with id ${session_id}.`);
    }
    const allowed =
      target.workspace_id === caller.workspace_id ||
      (await lineageOf(this.app, caller)).includes(target.id);
    if (!allowed) {
      return rejected(
        "out-of-scope",
        `Session ${target.id} is neither in workspace ${caller.workspace_id} nor in this ` +
          "session's handoff lineage.",
      );
    }

    const window = await this.app.store.sessionMessages.window(target.id, message_id, {
      before: before.value,
      after: after.value,
    });
    const at = window?.findIndex((one) => one.id === message_id) ?? -1;
    const center = window?.[at];
    if (window === undefined || center === undefined) {
      return rejected(
        "message-missing",
        `Session ${target.id} has no message with id ${message_id}.`,
      );
    }

    const payload = JSON.stringify({
      session_id: target.id,
      session_name: target.name,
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
