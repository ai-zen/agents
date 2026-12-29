import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { commandOutputContent } from "../builtin-tools/commandOutput.js";
import { type CommandResult, runCommand } from "../builtin-tools/commandRun.js";
import { describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import { ASYNC_EXEC_TOOL, ASYNC_TIMEOUT_TOOL } from "./names.js";
import type { AsyncTaskRow } from "./records.js";

export type AsyncTasksDeps = Pick<App, "settings" | "sessions" | "log" | "translator">;

const MAX_TIMER_MS = 2_147_483_647;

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
    const task_id = this.nextId(ASYNC_EXEC_TOOL);

    const controller = new AbortController();
    this.track(session_id, { kind: "exec", task_id, command }, () => controller.abort());
    this.supervise(session_id, agent);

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
            "[async-tasks] 任务「{task_id}」已结束，但它的结果没有送达：{why}",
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

  timer(input: {
    readonly session_id: string;
    readonly agent: Agent;
    readonly ms: number;
    readonly label?: string;
  }): string {
    const { session_id, agent, ms, label } = input;
    const task_id = this.nextId(ASYNC_TIMEOUT_TOOL);
    let remaining = ms;
    let timer: NodeJS.Timeout;

    const tick = (): void => {
      remaining -= MAX_TIMER_MS;
      if (remaining > 0) {
        timer = setTimeout(tick, Math.min(remaining, MAX_TIMER_MS));
        return;
      }

      this.untrack(task_id);
      void this.deliver({
        session_id,
        label: ASYNC_TIMEOUT_TOOL,
        content: JSON.stringify({
          task: ASYNC_TIMEOUT_TOOL,
          task_id,
          ms,
          ...(label === undefined ? {} : { label }),
          message: this.app.translator.t("时间到了：定时器「{task_id}」设定的 {ms}ms 已到期", {
            task_id,
            ms,
          }),
        }),
      });
    };

    timer = setTimeout(tick, Math.min(ms, MAX_TIMER_MS));
    this.track(session_id, { kind: "timeout", task_id, ms, ...(label === undefined ? {} : { label }) }, () =>
      clearTimeout(timer),
    );
    this.supervise(session_id, agent);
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
    const live = this.app.sessions.get(session_id);

    const session =
      live === undefined ? undefined : await this.app.sessions.liveIfAssembled(session_id, live);
    if (session === undefined) {
      this.app.log.warn(
        this.app.translator.t(
          "[async-tasks] [{label}] 结果无法送达会话「{session_id}」（该会话没有 agent）；已丢弃",
          { label, session_id },
        ),
      );
      return;
    }
    try {
      session.push({ content, priority: "high", source: { kind: "tool", label } });
    } catch (cause) {
      this.app.log.warn(
        this.app.translator.t(
          "[async-tasks] [{label}] 结果无法送达会话「{session_id}」（{why}）；已丢弃",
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
    const live = this.app.sessions.get(session_id);
    if (live === undefined) return;
    void live
      .then((session) => {
        session.emitUpdate({ sessionUpdate: "_async_tasks", tasks: this.tasksOf(session_id) });
      })
      .catch((cause: unknown) => {
        this.app.log.warn(
          this.app.translator.t("[async-tasks] 会话「{session_id}」的任务清单未能公布：{why}", {
            session_id,
            why: describe(cause),
          }),
        );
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
          t("[async-tasks] 会话「{session_id}」{how}：{count} 个任务已取消", {
            session_id,
            how: how === "stopped" ? t("已停止") : t("已终止"),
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
      "命令「{command}」因 {timeout}ms 超时被杀，它启动的每个进程一并被终止；下面是它在此之前的输出。",
      { command, timeout: timeoutMs ?? "?" },
    );
  }
  if (result.terminated === "aborted") {
    return t("命令「{command}」在结束前被中止；下面是它在此之前产生的输出。", { command });
  }
  if (result.truncated) {
    return t("命令「{command}」的输出超过了内存上限，进程因此被杀，其输出的尾部已经丢失。", {
      command,
    });
  }
  if (result.exitCode === null) {
    return t("命令「{command}」结束时没有退出码；以下是它返回的内容。", { command });
  }
  return t("命令「{command}」已结束，退出码为 {code}。", { command, code: result.exitCode });
}
