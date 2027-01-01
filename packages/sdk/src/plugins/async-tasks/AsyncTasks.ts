import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { commandOutputContent } from "../builtin-tools/commandOutput.js";
import { type CommandResult, runCommand } from "../builtin-tools/commandRun.js";
import { describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import { pushSessionUpdate } from "../session/push.js";
import { ASYNC_EXEC_TOOL } from "./names.js";
import type { AsyncTaskRow } from "./records.js";

export type AsyncTasksDeps = Pick<App, "settings" | "sessions" | "log" | "translator">;

interface InFlight {
  readonly session_id: string;

  readonly task: AsyncTaskRow;

  cancel(): void;
}

export class AsyncTasks {
  private readonly inflight = new Map<string, InFlight>();

  private readonly supervised = new Set<string>();

  private count = 0;

  constructor(private readonly app: AsyncTasksDeps) {}

  exec(input: {
    readonly session_id: string;
    readonly agent: Agent;
    readonly command: string;
    readonly cwd: string;
    readonly timeoutMs?: number;
  }): string {
    const { session_id, agent, command, cwd, timeoutMs } = input;
    this.count += 1;
    const task_id = `${ASYNC_EXEC_TOOL}-${this.count}`;

    const controller = new AbortController();
    this.track(session_id, { task_id, command }, () => controller.abort());
    this.supervise(session_id, agent);

    void runCommand({
      command,
      cwd,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      signal: controller.signal,
    })
      .then(async (result) => {
        const body = await commandOutputContent({
          tool: ASYNC_EXEC_TOOL,
          result,

          limit: this.app.settings.scoped({ cwd }).max_tool_output,
        });
        await this.deliver({
          session_id,
          label: ASYNC_EXEC_TOOL,
          content: withEnvelope(body, {
            task: ASYNC_EXEC_TOOL,
            task_id,
            command,
            ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
            message: outcomeMessage(result, command, timeoutMs, this.app.translator.t),
          }),
        });
      })
      .catch((cause: unknown) => {
        this.app.log.warn(
          this.app.translator.t(
            '[async-tasks] task "{task_id}" ended but its result was not delivered: {why}',
            {
              task_id,
              why: describe(cause),
            },
          ),
        );
      })
      .finally(() => {
        this.untrack(task_id);
      });

    return task_id;
  }

  tasksOf(session_id: string): AsyncTaskRow[] {
    const rows: AsyncTaskRow[] = [];
    for (const task of this.inflight.values()) {
      if (task.session_id === session_id) rows.push(task.task);
    }
    return rows;
  }

  cancel(task_id: string, session_id?: string): boolean {
    const task = this.inflight.get(task_id);
    if (task === undefined) return false;
    if (session_id !== undefined && task.session_id !== session_id) return false;
    this.untrack(task_id);
    task.cancel();
    return true;
  }

  private async deliver(input: {
    readonly session_id: string;

    readonly label: string;
    readonly content: string;
  }): Promise<void> {
    const { session_id, label, content } = input;
    const session = await this.app.sessions.liveOf(session_id);
    if (session === undefined) {
      this.app.log.warn(
        this.app.translator.t(
          '[async-tasks] [{label}] result could not be delivered to session "{session_id}" (it has no agent); dropped',
          { label, session_id },
        ),
      );
      return;
    }
    try {
      await session.push({ content, priority: "high", source: { kind: "tool", label } });
    } catch (cause) {
      this.app.log.warn(
        this.app.translator.t(
          '[async-tasks] [{label}] result could not be delivered to session "{session_id}" ({why}); dropped',
          { label, session_id, why: describe(cause) },
        ),
      );
    }
  }

  private track(session_id: string, task: AsyncTaskRow, cancel: () => void): void {
    this.inflight.set(task.task_id, { session_id, task, cancel });
    this.announce(session_id);
  }

  private untrack(task_id: string): void {
    const task = this.inflight.get(task_id);
    if (task === undefined) return;
    this.inflight.delete(task_id);
    this.announce(task.session_id);
  }

  private announce(session_id: string): void {
    pushSessionUpdate(this.app.sessions, this.app.log, {
      session_id,
      update: () => ({ sessionUpdate: "_async_tasks", tasks: this.tasksOf(session_id) }),
      fail: (id, why) =>
        this.app.translator.t(
          '[async-tasks] the task list of session "{session_id}" could not be announced: {why}',
          {
            session_id: id,
            why,
          },
        ),
    });
  }

  private supervise(session_id: string, agent: Agent): void {
    if (this.supervised.has(session_id)) return;
    this.supervised.add(session_id);
    const reap = (how: string): void => {
      this.supervised.delete(session_id);
      const mine = [...this.inflight]
        .filter(([, task]) => task.session_id === session_id)
        .map(([task_id]) => task_id);
      for (const task_id of mine) this.cancel(task_id);
      if (mine.length > 0) {
        const t = this.app.translator.t;
        this.app.log.warn(
          t('[async-tasks] session "{session_id}" {how}: {count} task(s) cancelled', {
            session_id,
            how: how === "stopped" ? t("stopped") : t("killed"),
            count: mine.length,
          }),
        );
      }
    };
    agent.on("stop", () => reap("stopped"));
    agent.on("kill", () => reap("killed"));
  }

  private nextId(kind: string): string {
    this.count += 1;
    return `${kind}-${this.count}`;
  }
}

function withEnvelope(body: string, fields: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ ...fields, ...(JSON.parse(body) as Record<string, unknown>) });
}

function outcomeMessage(
  result: CommandResult,
  command: string,
  timeoutMs: number | undefined,
  t: Translator,
): string {
  if (result.terminated === "timeout") {
    return t(
      'Command "{command}" was killed by its {timeout}ms timeout, together with every process it started; the output below is what it produced before that.',
      { command, timeout: timeoutMs ?? "?" },
    );
  }
  if (result.terminated === "aborted") {
    return t(
      'Command "{command}" was stopped before it finished; the output below is what it produced before that.',
      { command },
    );
  }
  if (result.truncated) {
    return t(
      'Command "{command}" wrote more than the in-memory cap, so it was killed there and the tail of its output is lost.',
      {
        command,
      },
    );
  }
  if (result.exitCode === null) {
    return t('Command "{command}" ended without an exit code; what came back is below.', {
      command,
    });
  }
  return t('Command "{command}" finished with exit code {code}.', {
    command,
    code: result.exitCode,
  });
}
