import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { commandOutputContent } from "../builtin-tools/commandOutput.js";
import { type CommandResult, runCommand } from "../builtin-tools/commandRun.js";
import { describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import { ASYNC_EXEC_TOOL, ASYNC_TIMEOUT_TOOL } from "./names.js";

export type AsyncTasksDeps = Pick<App, "settings" | "sessions" | "log" | "translator">;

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
            message: outcomeMessage(result, command, timeoutMs, this.app.translator.t),
          }),
        });
      })
      .catch((cause: unknown) => {
        this.app.log.warn(
          this.app.translator.t("[async-tasks] 任务「{taskId}」已结束，但它的结果没有送达：{why}", {
            taskId,
            why: describe(cause),
          }),
        );
      })
      .finally(() => {
        this.inflight.delete(taskId);
      });

    return taskId;
  }

  timer(input: {
    readonly sessionId: string;
    readonly agent: Agent;
    readonly ms: number;
    readonly label?: string;
  }): string {
    const { sessionId, agent, ms, label } = input;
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
          ...(label === undefined ? {} : { label }),
          message: this.app.translator.t("时间到了：定时器「{taskId}」设定的 {ms}ms 已到期", {
            taskId,
            ms,
          }),
        }),
      });
    };

    timer = setTimeout(tick, Math.min(ms, MAX_TIMER_MS));
    this.track(taskId, { sessionId, cancel: () => clearTimeout(timer) });
    this.supervise(sessionId, agent);
    return taskId;
  }

  cancel(taskId: string, sessionId?: string): boolean {
    const task = this.inflight.get(taskId);
    if (task === undefined) return false;
    if (sessionId !== undefined && task.sessionId !== sessionId) return false;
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
        this.app.translator.t(
          "[async-tasks] [{label}] 结果无法送达会话「{sessionId}」（该会话没有 agent）；已丢弃",
          { label, sessionId },
        ),
      );
      return;
    }
    try {
      session.push({ content, priority: "high", source: { kind: "system", label } });
    } catch (cause) {
      this.app.log.warn(
        this.app.translator.t(
          "[async-tasks] [{label}] 结果无法送达会话「{sessionId}」（{why}）；已丢弃",
          { label, sessionId, why: describe(cause) },
        ),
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
      if (mine.length > 0) {
        const t = this.app.translator.t;
        this.app.log.warn(
          t("[async-tasks] 会话「{sessionId}」{how}：{count} 个任务已取消", {
            sessionId,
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
