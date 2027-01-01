import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import { emitFact } from "../../app/events.js";
import { KeepAwake, KEEP_AWAKE_SETTING } from "./KeepAwake.js";
import { nextCronTime, validateTimezone } from "./cron.js";
import type {
  ScheduleMissed,
  ScheduleRow,
  ScheduleRule,
  ScheduleRuleInput,
  ScheduleTarget,
} from "./records.js";

export type SchedulesDeps = Pick<
  App,
  | "store"
  | "sessions"
  | "workspaces"
  | "agents"
  | "events"
  | "clock"
  | "ids"
  | "log"
  | "translator"
  | "settings"
>;

export const SCHEDULE_SOURCE_LABEL = "scheduled task";

const MISSED_GRACE_MS = 5 * 60_000;

// 分钟级扫描：远的目标每分钟看一次，临近（≤ 60 s）的精确 arm 一个短定时器
const SCAN_INTERVAL_MS = 60_000;

// 两次调度轮次之间墙钟比单调时钟多走这么久，就当作系统刚从挂起中恢复（睡眠）
const SUSPEND_MIN_MS = 10_000;

export interface TickOptions {
  /** 系统刚从挂起恢复或宿主刚启动后的第一轮：超宽限的 once 档期补跑一次。 */
  readonly recovered?: boolean;
}

export interface CreateScheduleInput {
  readonly target: ScheduleTarget;
  readonly message: string;
  readonly rule: ScheduleRuleInput;
  readonly missed?: ScheduleMissed;
  readonly enabled?: boolean;
  readonly created_by?: string | null;
}

export interface UpdateScheduleInput {
  readonly target?: ScheduleTarget;
  readonly message?: string;
  readonly rule?: ScheduleRuleInput;
  readonly missed?: ScheduleMissed;
  readonly enabled?: boolean;
}

export type ScheduleChangedAction = "created" | "updated" | "deleted" | "fired";

export class Schedules {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private chain: Promise<void> = Promise.resolve();
  private lastTick: { readonly wall: number; readonly monotonic: number } | undefined;
  private readonly keepAwake: KeepAwake;

  constructor(private readonly app: SchedulesDeps) {
    this.keepAwake = new KeepAwake(app.log, app.translator.t);
  }

  start(): void {
    this.stopped = false;
    void this.tick(this.app.clock.now(), { recovered: true }).catch((cause: unknown) => {
      this.app.log.warn(
        this.app.translator.t("The schedule tick failed: {why}", { why: describe(cause) }),
      );
    });
  }

  dispose(): void {
    this.stopped = true;
    this.keepAwake.release();
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  async create(input: CreateScheduleInput): Promise<ScheduleRow> {
    const now = this.app.clock.now();
    const message = this.validMessage(input.message);
    const target = await this.validTarget(input.target);
    const rule = this.validRule(input.rule, now);
    const next_run_at = nextRunAfter(rule, now);
    if (next_run_at === null) {
      throw this.invalidRule("the rule has no future occurrence");
    }

    const row: ScheduleRow = {
      id: this.app.ids.next(),
      target,
      message,
      rule,
      missed: input.missed ?? "once",
      enabled: input.enabled ?? true,
      created_by: input.created_by ?? null,
      next_run_at,
      last_run_at: null,
      last_status: null,
      last_error: null,
      created_at: now,
      updated_at: now,
    };
    await this.app.store.schedules.put(row);
    this.changed(row.id, "created");
    await this.reschedule();
    return row;
  }

  async list(): Promise<ScheduleRow[]> {
    return await this.app.store.schedules.list();
  }

  async get(id: string): Promise<ScheduleRow | undefined> {
    return await this.app.store.schedules.get(id);
  }

  async update(id: string, input: UpdateScheduleInput): Promise<ScheduleRow> {
    const row = await this.mustGet(id);
    const now = this.app.clock.now();
    const message = input.message === undefined ? row.message : this.validMessage(input.message);
    const target = input.target === undefined ? row.target : await this.validTarget(input.target);
    const rule = input.rule === undefined ? row.rule : this.validRule(input.rule, now);
    const enabled = input.enabled ?? row.enabled;

    let next_run_at = row.next_run_at;
    if (input.rule !== undefined) next_run_at = nextRunAfter(rule, now);
    if (
      enabled &&
      (!row.enabled || input.rule !== undefined) &&
      (next_run_at === null || next_run_at <= now)
    ) {
      next_run_at = nextRunAfter(rule, now);
    }
    if (enabled && next_run_at === null) {
      throw this.invalidRule("the rule has no future occurrence");
    }

    const next: ScheduleRow = {
      ...row,
      target,
      message,
      rule,
      missed: input.missed ?? row.missed,
      enabled,
      next_run_at,
      updated_at: now,
    };
    await this.app.store.schedules.put(next);
    this.changed(id, "updated");
    await this.reschedule();
    return next;
  }

  async delete(id: string): Promise<boolean> {
    const row = await this.app.store.schedules.get(id);
    if (row === undefined) return false;
    await this.app.store.schedules.delete(id);
    this.changed(id, "deleted");
    await this.reschedule();
    return true;
  }

  tick(now: number = this.app.clock.now(), options: TickOptions = {}): Promise<void> {
    const recovered = options.recovered === true;
    const run = async (): Promise<void> => {
      const due = (await this.app.store.schedules.list())
        .filter((row) => row.enabled && row.next_run_at !== null && row.next_run_at <= now)
        .sort((a, b) => (a.next_run_at ?? 0) - (b.next_run_at ?? 0));
      for (const row of due) await this.processDue(row, now, recovered);
      await this.reschedule();
    };
    this.chain = this.chain.then(run, run);
    return this.chain;
  }

  private async processDue(row: ScheduleRow, now: number, recovered: boolean): Promise<void> {
    const current = await this.app.store.schedules.get(row.id);
    if (current === undefined || !current.enabled || current.next_run_at === null) return;
    if (current.next_run_at > now) return;
    const scheduled = current.next_run_at;
    const overdue = now - scheduled;
    const late = overdue > MISSED_GRACE_MS;
    const next = nextRunAfter(current.rule, now);
    const finished = current.rule.kind === "at";

    if ((late && !recovered) || current.missed === "skip") {
      await this.app.store.schedules.put(this.skippedRow(current, now, next, finished));
      this.changed(current.id, "fired");
      return;
    }

    if (late) {
      this.app.log.info(
        this.app.translator.t('Schedule "{id}" missed its slot by {ms} ms: running it once now', {
          id: current.id,
          ms: overdue,
        }),
      );
    }

    await this.app.store.schedules.put(this.claimedRow(current, now, next, finished));

    let status: ScheduleRow["last_status"] = "ok";
    let error: string | null = null;
    let disable = false;
    try {
      await this.deliver(current, scheduled);
    } catch (cause) {
      disable = isGoneTarget(cause);
      status = "error";
      error = describe(cause);
      this.app.log.warn(
        this.app.translator.t('Schedule "{id}" failed to fire: {why}', {
          id: current.id,
          why: error,
        }),
      );
    }

    await this.recordOutcome(current.id, status, error, disable);
    this.changed(current.id, "fired");
  }

  private skippedRow(
    current: ScheduleRow,
    now: number,
    next: number | null,
    finished: boolean,
  ): ScheduleRow {
    return {
      ...current,
      next_run_at: next,
      enabled: next === null || finished ? false : current.enabled,
      last_run_at: now,
      last_status: "skipped",
      last_error: this.app.translator.t("Missed the scheduled time; skipped"),
      updated_at: now,
    };
  }

  private claimedRow(
    current: ScheduleRow,
    now: number,
    next: number | null,
    finished: boolean,
  ): ScheduleRow {
    return {
      ...current,
      next_run_at: next,
      enabled: next === null || finished ? false : current.enabled,
      last_run_at: now,
      updated_at: now,
    };
  }

  private async recordOutcome(
    id: string,
    status: ScheduleRow["last_status"],
    error: string | null,
    disable: boolean,
  ): Promise<void> {
    const latest = await this.app.store.schedules.get(id);
    if (latest === undefined) return;
    const result: ScheduleRow = {
      ...latest,
      last_status: status,
      last_error: error,
      enabled: disable ? false : latest.enabled,
      next_run_at: disable ? null : latest.next_run_at,
      updated_at: this.app.clock.now(),
    };
    await this.app.store.schedules.put(result);
  }

  private async deliver(row: ScheduleRow, scheduled: number): Promise<void> {
    const t = this.app.translator.t;
    const session_id = await this.targetSessionOf(row);
    this.app.log.info(
      t('Schedule "{id}" is due: starting delivery to session "{session_id}" ({late} ms late)', {
        id: row.id,
        session_id,
        late: this.app.clock.now() - scheduled,
      }),
    );
    const beforeWake = this.app.clock.now();
    const session = await this.app.sessions.wake(session_id);
    const afterWake = this.app.clock.now();
    await session.push({
      content: row.message,
      priority: "high",
      source: { kind: "system", label: SCHEDULE_SOURCE_LABEL },
      idempotency_key: `schedule:${row.id}:${scheduled}`,
    });
    this.app.log.info(
      t('Schedule "{id}" delivered: wake {wake} ms, push {push} ms', {
        id: row.id,
        wake: afterWake - beforeWake,
        push: this.app.clock.now() - afterWake,
      }),
    );
  }

  private async targetSessionOf(row: ScheduleRow): Promise<string> {
    if (row.target.kind === "session") {
      if ((await this.app.sessions.row(row.target.session_id)) === undefined) {
        throw new HostError(
          "schedule-target-missing",
          this.app.translator.t('The target session "{session_id}" was deleted', {
            session_id: row.target.session_id,
          }),
          { entity: "schedule", schedule_id: row.id },
        );
      }
      return row.target.session_id;
    }
    try {
      const created = await this.app.sessions.createIn(
        row.target.workspace_id,
        row.target.agent_id === null ? {} : { agent_id: row.target.agent_id },
      );
      return created.id;
    } catch (cause) {
      if (cause instanceof HostError && cause.code === "workspace-missing") {
        throw new HostError(
          "schedule-target-missing",
          this.app.translator.t('The target workspace "{workspace_id}" was deleted', {
            workspace_id: row.target.workspace_id,
          }),
          { entity: "schedule", schedule_id: row.id },
        );
      }
      throw cause;
    }
  }

  private validMessage(message: string): string {
    if (message.trim() === "") {
      throw new HostError(
        "input-invalid",
        this.app.translator.t("A schedule message must not be empty"),
        {
          entity: "schedule",
          field: "message",
        },
      );
    }
    return message;
  }

  private async validTarget(target: ScheduleTarget): Promise<ScheduleTarget> {
    if (target.kind === "session") {
      if ((await this.app.sessions.row(target.session_id)) === undefined) {
        throw new HostError(
          "session-missing",
          this.app.translator.t('The target session "{session_id}" does not exist', {
            session_id: target.session_id,
          }),
          { entity: "session", session_id: target.session_id },
        );
      }
      return target;
    }
    if ((await this.app.workspaces.row(target.workspace_id)) === undefined) {
      throw new HostError(
        "workspace-missing",
        this.app.translator.t('The target workspace "{workspace_id}" does not exist', {
          workspace_id: target.workspace_id,
        }),
        { entity: "workspace", workspace_id: target.workspace_id },
      );
    }
    if (target.agent_id !== null && this.app.agents.get(target.agent_id) === undefined) {
      throw new HostError(
        "agent-missing",
        this.app.translator.t('The target agent "{agent_id}" does not exist', {
          agent_id: target.agent_id,
        }),
        { entity: "agent", agent_id: target.agent_id },
      );
    }
    return target;
  }

  private validRule(input: ScheduleRuleInput, now: number): ScheduleRule {
    if (input.kind === "at") {
      if (!Number.isFinite(input.at) || input.at <= now) {
        throw this.invalidRule("at must be a future timestamp");
      }
      return { kind: "at", at: input.at };
    }
    if (input.kind === "every") {
      if (!Number.isFinite(input.every) || !Number.isInteger(input.every) || input.every <= 0) {
        throw this.invalidRule("every must be a positive integer number of milliseconds");
      }
      return { kind: "every", every: input.every };
    }
    const tz = input.tz === undefined || input.tz === null ? defaultTimezone() : input.tz;
    try {
      validateTimezone(tz);
    } catch {
      throw this.invalidRule(`unknown timezone: ${tz}`);
    }
    try {
      if (nextCronTime(input.expr, tz, now) === null) {
        throw this.invalidRule("the cron expression has no future occurrence");
      }
    } catch (cause) {
      if (cause instanceof HostError) throw cause;
      throw this.invalidRule(describe(cause));
    }
    return { kind: "cron", expr: input.expr, tz };
  }

  private invalidRule(why: string): HostError {
    return new HostError(
      "schedule-invalid-rule",
      this.app.translator.t("Invalid schedule rule: {why}", { why }),
      { entity: "schedule", field: "rule" },
    );
  }

  private async mustGet(id: string): Promise<ScheduleRow> {
    const row = await this.app.store.schedules.get(id);
    if (row === undefined) {
      throw new HostError(
        "schedule-missing",
        this.app.translator.t('Schedule "{schedule_id}" does not exist', { schedule_id: id }),
        { entity: "schedule", schedule_id: id },
      );
    }
    return row;
  }

  private changed(schedule_id: string, action: ScheduleChangedAction): void {
    emitFact(this.app.events, { name: "schedule.changed", schedule_id, action });
  }

  private async reschedule(): Promise<void> {
    if (this.stopped) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;

    const now = this.app.clock.now();
    let earliest: number | null = null;
    for (const row of await this.app.store.schedules.list()) {
      if (!row.enabled || row.next_run_at === null) continue;
      if (earliest === null || row.next_run_at < earliest) earliest = row.next_run_at;
    }
    this.keepAwake.hold(
      earliest !== null && this.app.settings.read<boolean>(KEEP_AWAKE_SETTING) === true,
    );
    if (earliest === null) return;

    const delay = earliest - now;
    const wait = delay <= 0 ? 0 : Math.min(delay, SCAN_INTERVAL_MS);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const at = this.app.clock.now();
      void this.tick(at, { recovered: this.resumedFromSuspend(at) }).catch((cause: unknown) => {
        this.app.log.warn(
          this.app.translator.t("The schedule tick failed: {why}", { why: describe(cause) }),
        );
      });
    }, wait);
    this.timer.unref?.();
  }

  // 墙钟（Date.now）包括挂起时间，performance.now 的单调时钟不包括：两者差值突增即刚睡过
  private resumedFromSuspend(now: number): boolean {
    const monotonic = performance.now();
    const previous = this.lastTick;
    this.lastTick = { wall: now, monotonic };
    if (previous === undefined) return false;
    const wall = now - previous.wall;
    const elapsed = monotonic - previous.monotonic;
    if (wall - elapsed < SUSPEND_MIN_MS) return false;
    this.app.log.info(
      this.app.translator.t(
        "Scheduler: the system resumed from suspend (wall clock advanced {wall} ms, monotonic clock {mono} ms)",
        {
          wall,
          mono: elapsed,
        },
      ),
    );
    return true;
  }
}

export function nextRunAfter(rule: ScheduleRule, from: number): number | null {
  if (rule.kind === "at") return rule.at > from ? rule.at : null;
  if (rule.kind === "every") return from + rule.every;
  return nextCronTime(rule.expr, rule.tz, from);
}

export function defaultTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function isGoneTarget(cause: unknown): boolean {
  return cause instanceof HostError && cause.code === "schedule-target-missing";
}
