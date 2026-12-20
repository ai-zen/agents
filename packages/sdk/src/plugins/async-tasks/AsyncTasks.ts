import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { commandOutputContent } from "../builtin-tools/commandOutput.js";
import { type CommandResult, runCommand } from "../builtin-tools/commandRun.js";
import { describe } from "../../app/document.js";
import { ASYNC_EXEC_TOOL, ASYNC_TIMEOUT_TOOL } from "./names.js";

export type AsyncTasksDeps = Pick<App, "settings" | "sessions" | "log">;

const MAX_TIMER_MS = 2_147_483_647;

interface InFlight {

  readonly sessionId: string;

  cancel(): void;
}

export class AsyncTasks {

  private readonly inflight = new Map<string, InFlight>();

  private readonly supervised = new Set<string>();

  private count = 0;

  constructor(private readonly app: AsyncTasksDeps) {}

  exec(input: {
    readonly sessionId: string;
    readonly agent: Agent;
    readonly command: string;
    readonly cwd: string;
    readonly timeoutMs?: number;
  }): string {
    const { sessionId, agent, command, cwd, timeoutMs } = input;
    const taskId = this.nextId(ASYNC_EXEC_TOOL);

    const controller = new AbortController();
    this.track(taskId, { sessionId, cancel: () => controller.abort() });
    this.supervise(sessionId, agent);

    const run = runCommand({
      command,
      cwd,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      signal: controller.signal,
    });
    void run.result
      .then(async (result) => {
        const body = await commandOutputContent({
          tool: ASYNC_EXEC_TOOL,
          result,

          limit: this.app.settings.scoped({ cwd }).maxToolOutput,
        });
        await this.deliver({
          sessionId,
          label: ASYNC_EXEC_TOOL,
          content: withEnvelope(body, {
            task: ASYNC_EXEC_TOOL,
            taskId,
            command,
            ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
            message: outcomeMessage(result, command, timeoutMs),
          }),
        });
      })
      .catch((cause: unknown) => {

        this.app.log.warn(`[async-tasks] task "${taskId}" ended but its result was not delivered: ${describe(cause)}`);
      })
      .finally(() => {
        this.inflight.delete(taskId);
      });

    return taskId;
  }

  timer(input: { readonly sessionId: string; readonly agent: Agent; readonly ms: number }): string {
    const { sessionId, agent, ms } = input;
    const taskId = this.nextId(ASYNC_TIMEOUT_TOOL);
    let remaining = ms;
    let timer: NodeJS.Timeout;

    const tick = (): void => {
      remaining -= MAX_TIMER_MS;
      if (remaining > 0) {
        timer = setTimeout(tick, Math.min(remaining, MAX_TIMER_MS));
        return;
      }

      this.inflight.delete(taskId);
      void this.deliver({
        sessionId,
        label: ASYNC_TIMEOUT_TOOL,
        content: JSON.stringify({
          task: ASYNC_TIMEOUT_TOOL,
          taskId,
          ms,
          message: `Time is up: timer "${taskId}" was set for ${ms}ms and has fired.`,
        }),
      });
    };

    timer = setTimeout(tick, Math.min(ms, MAX_TIMER_MS));
    this.track(taskId, { sessionId, cancel: () => clearTimeout(timer) });
    this.supervise(sessionId, agent);
    return taskId;
  }

  cancel(taskId: string): boolean {
    const task = this.inflight.get(taskId);
    if (task === undefined) return false;
    this.inflight.delete(taskId);
    task.cancel();
    return true;
  }

  private async deliver(input: {
    readonly sessionId: string;

    readonly label: string;
    readonly content: string;
  }): Promise<void> {
    const { sessionId, label, content } = input;
    const live = this.app.sessions.get(sessionId);

    const session =
      live === undefined ? undefined : await this.app.sessions.liveIfAssembled(sessionId, live);
    if (session === undefined) {
      this.app.log.warn(
        `[async-tasks] [${label}] result could not be delivered to session "${sessionId}" (it has no agent); dropped`,
      );
      return;
    }
    try {
      session.push({ content, priority: "high", source: { kind: "system", label } });
    } catch (cause) {

      this.app.log.warn(
        `[async-tasks] [${label}] result could not be delivered to session "${sessionId}" (${describe(cause)}); dropped`,
      );
    }
  }

  private track(taskId: string, task: InFlight): void {
    this.inflight.set(taskId, task);
  }

  private supervise(sessionId: string, agent: Agent): void {
    if (this.supervised.has(sessionId)) return;
    this.supervised.add(sessionId);
    const reap = (how: string): void => {
      this.supervised.delete(sessionId);
      const mine = [...this.inflight]
        .filter(([, task]) => task.sessionId === sessionId)
        .map(([taskId]) => taskId);
      for (const taskId of mine) this.cancel(taskId);
      if (mine.length > 0) this.app.log.warn(`[async-tasks] session "${sessionId}" ${how}: ${mine.length} task(s) cancelled`);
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
): string {
  if (result.terminated === "timeout") {
    return `Command "${command}" was killed by its ${timeoutMs}ms timeout, together with every process it started; the output below is what it produced before that.`;
  }
  if (result.terminated === "aborted") {
    return `Command "${command}" was stopped before it finished; the output below is what it produced before that.`;
  }
  if (result.truncated) {
    return `Command "${command}" wrote more than the in-memory cap, so it was killed there and the tail of its output is lost.`;
  }
  if (result.exitCode === null) {
    return `Command "${command}" ended without an exit code; what came back is below.`;
  }
  return `Command "${command}" finished with exit code ${result.exitCode}.`;
}
