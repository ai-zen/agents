import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import { objectArg, stringArg } from "../builtin-tools/args.js";
import {
  SCHEDULE_CREATE_TOOL,
  SCHEDULE_DELETE_TOOL,
  SCHEDULE_LIST_TOOL,
  SCHEDULE_UPDATE_TOOL,
} from "./names.js";
import type { ScheduleMissed, ScheduleRuleInput, ScheduleRow, ScheduleTarget } from "./records.js";

export type ScheduleToolsDeps = Pick<App, "schedules" | "sessions" | "agents">;

export function createScheduleTools(app: ScheduleToolsDeps): Tool[] {
  return [
    new ScheduleCreateTool(app),
    new ScheduleListTool(app),
    new ScheduleUpdateTool(app),
    new ScheduleDeleteTool(app),
  ];
}

const HINT =
  "Schedules are owned by the session that created them: list, update and delete only see that " +
  "session's own schedules. A due schedule delivers `message` into its target session (waking it " +
  'first if needed) or creates a new session for it, with source label "定时任务".';

const NOT_FOUND_HINT =
  "There is no schedule with that id among this session's own schedules: it was deleted, or it " +
  "belongs to another session.";

function callerOf(ctx: ToolCallContext, tool: string): string {
  const caller = ctx.session_id;
  if (caller === undefined || caller === "") {
    throw new Error(
      `Cannot use "${tool}": this agent belongs to no session, so it has no schedules of its own`,
    );
  }
  return caller;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function defaultAgentOf(app: ScheduleToolsDeps, agent_id: string | null): string | null {
  if (agent_id === null) return null;
  return app.agents.get(agent_id) === undefined ? null : agent_id;
}

function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === "string" && value.length > 0) return value;
  return undefined;
}

function nullableNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function ruleOf(
  input: Record<string, unknown>,
  required: boolean,
): ScheduleRuleInput | undefined | "invalid" {
  const at = nullableNumber(input.at);
  const every = nullableNumber(input.every);
  const cron = nullableString(input.cron);
  const timezone = nullableString(input.timezone);
  const given = [at, every, cron].filter((one) => one !== undefined && one !== null);
  if (given.length === 0) return required ? "invalid" : undefined;
  if (given.length > 1) return "invalid";
  if (at !== undefined && at !== null) return { kind: "at", at };
  if (every !== undefined && every !== null) return { kind: "every", every };
  if (cron !== undefined && cron !== null) {
    return { kind: "cron", expr: cron, ...(timezone === undefined ? {} : { tz: timezone }) };
  }
  return "invalid";
}

function missedOf(value: unknown): ScheduleMissed | undefined | "invalid" {
  if (value === null || value === undefined) return undefined;
  if (value === "once" || value === "skip") return value;
  return "invalid";
}

function scheduleView(row: ScheduleRow): Record<string, unknown> {
  return {
    id: row.id,
    target: row.target,
    message: row.message,
    rule: row.rule,
    missed: row.missed,
    enabled: row.enabled,
    created_by: row.created_by,
    next_run_at: row.next_run_at,
    last_run_at: row.last_run_at,
    last_status: row.last_status,
    last_error: row.last_error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function rejection(cause: unknown): string {
  if (cause instanceof HostError) {
    return json({ rejected: cause.code, hint: cause.message });
  }
  return json({
    rejected: "internal",
    hint: cause instanceof Error ? cause.message : String(cause),
  });
}

class ScheduleCreateTool implements Tool {
  readonly name = SCHEDULE_CREATE_TOOL;
  readonly description = [
    "Schedule a message to be delivered at a future time, either back into this session (a",
    "reminder to myself) or into a new session opened at that time. A schedule is a time plus a",
    "message delivered to a target session.",
    "Exactly one rule field must be given: `at` (one-shot epoch milliseconds), `every` (fixed",
    "interval in milliseconds) or `cron` (5-field cron: minute hour day-of-month month",
    "day-of-week, with an optional IANA `timezone`; null means the host's local timezone).",
    'The default target is this session (`target: "self"`). With `target: "new-session"` the',
    "new session opens in this session's workspace and uses this session's agent unless `agent_id`",
    "is given (null also means this session's agent). The new session starts with an empty",
    "context, so write `message` as a self-contained instruction.",
    '`missed` decides what happens when a run time passes while the host is down: "once" (the',
    'default) catches up once within the 5-minute grace window and otherwise skips; "skip"',
    "always skips the missed run and waits for the next one.",
    "New schedules are enabled; a one-shot schedule disables itself after firing.",
  ].join(" ");
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      message: {
        type: "string",
        description: "The message delivered to the target session when the schedule fires",
      },
      target: {
        type: "string",
        enum: ["self", "new-session"],
        description:
          '"self" delivers into this session; "new-session" opens a new session when it fires',
      },
      at: {
        type: ["number", "null"],
        description:
          "One-shot rule: epoch milliseconds at which to fire (null unless using this rule)",
      },
      every: {
        type: ["number", "null"],
        description: "Interval rule: milliseconds between runs (null unless using this rule)",
      },
      cron: {
        type: ["string", "null"],
        description:
          "Cron rule: 5 fields `minute hour day-of-month month day-of-week` (null unless using this rule)",
      },
      timezone: {
        type: ["string", "null"],
        description: "IANA timezone for a cron rule (null means the host's local timezone)",
      },
      missed: {
        type: ["string", "null"],
        enum: ["once", "skip", null],
        description: 'Missed-run policy: "once" (default) or "skip"; null means "once"',
      },
      agent_id: {
        type: ["string", "null"],
        description: "Agent for a new-session target (null means this session's agent)",
      },
    },
    required: ["message", "target", "at", "every", "cron", "timezone", "missed", "agent_id"],
    additionalProperties: false,
  };

  constructor(private readonly app: ScheduleToolsDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const caller = callerOf(ctx, SCHEDULE_CREATE_TOOL);
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const message = stringArg(args, "message");
    if (message === undefined) return `${SCHEDULE_CREATE_TOOL} expects "message" to be a string`;

    const targetKind = args.target === undefined || args.target === null ? "self" : args.target;
    if (targetKind !== "self" && targetKind !== "new-session") {
      return `${SCHEDULE_CREATE_TOOL} expects "target" to be "self" or "new-session", got ${JSON.stringify(args.target)}`;
    }
    const callerRow = await this.app.sessions.row(caller);
    let target: ScheduleTarget;
    if (targetKind === "self") {
      target = { kind: "session", session_id: caller };
    } else {
      const agentArg = nullableString(args.agent_id);
      const workspace_id = callerRow?.workspace_id;
      if (workspace_id === undefined) {
        return json({ rejected: "session-missing", hint: NOT_FOUND_HINT });
      }
      const agent_id =
        typeof agentArg === "string"
          ? agentArg
          : defaultAgentOf(this.app, callerRow?.agent_id ?? null);
      target = { kind: "new-session", workspace_id, agent_id };
    }

    const rule = ruleOf(args, true);
    if (rule === "invalid" || rule === undefined) {
      return json({
        rejected: "schedule-invalid-rule",
        hint: "Give exactly one of at, every or cron.",
      });
    }
    const missed = missedOf(args.missed);
    if (missed === "invalid") {
      return json({ rejected: "schedule-invalid-rule", hint: 'missed must be "once" or "skip".' });
    }

    try {
      const row = await this.app.schedules.create({
        target,
        message,
        rule,
        ...(missed === undefined ? {} : { missed }),
        created_by: caller,
      });
      return json({ created: true, schedule: scheduleView(row), hint: HINT });
    } catch (cause) {
      return rejection(cause);
    }
  }
}

class ScheduleListTool implements Tool {
  readonly name = SCHEDULE_LIST_TOOL;
  readonly description = [
    "List the schedules created by this session (disabled ones included): for each, its target,",
    "message, rule, missed-run policy, next run time, last run time and last result.",
  ].join(" ");
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {},
    additionalProperties: false,
  };

  constructor(private readonly app: ScheduleToolsDeps) {}

  async call(_input: unknown, ctx: ToolCallContext): Promise<string> {
    const caller = callerOf(ctx, SCHEDULE_LIST_TOOL);
    const schedules = (await this.app.schedules.list())
      .filter((row) => row.created_by === caller)
      .map(scheduleView);
    return json({ schedules, hint: HINT });
  }
}

class ScheduleUpdateTool implements Tool {
  readonly name = SCHEDULE_UPDATE_TOOL;
  readonly description = [
    "Update one of this session's own schedules: its message, rule (at, every or cron), missed",
    "policy, target, or whether it is enabled. Leave a field out or pass null to keep it as it",
    "is. Changing the rule computes the next run time from now. Only schedules with",
    "`created_by` equal to this session can be updated.",
  ].join(" ");
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      schedule_id: {
        type: "string",
        description: "Id of the schedule to update",
      },
      message: {
        type: ["string", "null"],
        description: "New message body (null keeps the current one)",
      },
      target: {
        type: ["string", "null"],
        enum: ["self", "new-session", null],
        description:
          'New target: "self" for this session or "new-session" (null keeps the current target)',
      },
      agent_id: {
        type: ["string", "null"],
        description:
          "Agent for a new-session target (only used when changing the target; null means this session's agent)",
      },
      at: {
        type: ["number", "null"],
        description: "One-shot rule timestamp in epoch milliseconds (null keeps the current rule)",
      },
      every: {
        type: ["number", "null"],
        description: "Interval rule in milliseconds (null keeps the current rule)",
      },
      cron: {
        type: ["string", "null"],
        description: "Cron rule expression (null keeps the current rule)",
      },
      timezone: {
        type: ["string", "null"],
        description: "IANA timezone for a cron rule (null means the host's local timezone)",
      },
      missed: {
        type: ["string", "null"],
        enum: ["once", "skip", null],
        description: 'Missed-run policy: "once" or "skip" (null keeps the current one)',
      },
      enabled: {
        type: ["boolean", "null"],
        description: "Whether the schedule is enabled (null keeps it as it is)",
      },
    },
    required: ["schedule_id"],
    additionalProperties: false,
  };

  constructor(private readonly app: ScheduleToolsDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const caller = callerOf(ctx, SCHEDULE_UPDATE_TOOL);
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const schedule_id = stringArg(args, "schedule_id");
    if (schedule_id === undefined || schedule_id === "") {
      return `${SCHEDULE_UPDATE_TOOL} expects "schedule_id" to be a non-empty string`;
    }
    const row = await this.app.schedules.get(schedule_id);
    if (row === undefined || row.created_by !== caller) {
      return json({ found: false, hint: NOT_FOUND_HINT });
    }

    const rule = ruleOf(args, false);
    if (rule === "invalid") {
      return json({
        found: true,
        rejected: "schedule-invalid-rule",
        hint: "Give exactly one of at, every or cron to change the rule.",
      });
    }
    const missed = missedOf(args.missed);
    if (missed === "invalid") {
      return json({
        found: true,
        rejected: "schedule-invalid-rule",
        hint: 'missed must be "once" or "skip".',
      });
    }

    const message = nullableString(args.message);
    const enabled = typeof args.enabled === "boolean" ? args.enabled : undefined;
    const target = await this.targetOf(row, args, caller);
    if (target === "invalid") {
      return json({
        found: true,
        rejected: "schedule-invalid-rule",
        hint: 'target must be "self" or "new-session".',
      });
    }

    try {
      const updated = await this.app.schedules.update(schedule_id, {
        ...(message === undefined || message === null ? {} : { message }),
        ...(rule === undefined ? {} : { rule }),
        ...(missed === undefined ? {} : { missed }),
        ...(enabled === undefined ? {} : { enabled }),
        ...(target === undefined ? {} : { target }),
      });
      return json({ found: true, schedule: scheduleView(updated), hint: HINT });
    } catch (cause) {
      return rejection(cause);
    }
  }

  private async targetOf(
    row: ScheduleRow,
    args: Record<string, unknown>,
    caller: string,
  ): Promise<ScheduleTarget | undefined | "invalid"> {
    if (args.target === undefined || args.target === null) return undefined;
    if (args.target === "self") return { kind: "session", session_id: caller };
    if (args.target !== "new-session") return "invalid";
    const existingWorkspace =
      row.target.kind === "new-session" ? row.target.workspace_id : undefined;
    const workspace_id = existingWorkspace ?? (await this.app.sessions.row(caller))?.workspace_id;
    if (workspace_id === undefined) return undefined;
    const agentArg = nullableString(args.agent_id);
    const agent_id =
      typeof agentArg === "string"
        ? agentArg
        : row.target.kind === "new-session"
          ? row.target.agent_id
          : defaultAgentOf(this.app, (await this.app.sessions.row(caller))?.agent_id ?? null);
    return { kind: "new-session", workspace_id, agent_id };
  }
}

class ScheduleDeleteTool implements Tool {
  readonly name = SCHEDULE_DELETE_TOOL;
  readonly description = [
    "Delete one of this session's own schedules by id. A schedule created by another session",
    "cannot be seen or deleted here.",
  ].join(" ");
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      schedule_id: {
        type: "string",
        description: "Id of the schedule to delete",
      },
    },
    required: ["schedule_id"],
    additionalProperties: false,
  };

  constructor(private readonly app: ScheduleToolsDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const caller = callerOf(ctx, SCHEDULE_DELETE_TOOL);
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const schedule_id = stringArg(args, "schedule_id");
    if (schedule_id === undefined || schedule_id === "") {
      return `${SCHEDULE_DELETE_TOOL} expects "schedule_id" to be a non-empty string`;
    }
    const row = await this.app.schedules.get(schedule_id);
    if (row === undefined || row.created_by !== caller) {
      return json({ found: false, hint: NOT_FOUND_HINT });
    }
    await this.app.schedules.delete(schedule_id);
    return json({ found: true, deleted: true });
  }
}
