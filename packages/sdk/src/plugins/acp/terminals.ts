import type { AgentNS } from "@ai-zen/agents-core";
import { ASYNC_EXEC_TOOL } from "../async-tasks/names.js";

export type AcpForegroundState = "running" | "idle" | "requires_action" | "unknown";

export interface AcpTerminalUpdate {
  readonly sessionUpdate: "terminal_update";
  readonly terminalId: string;
  readonly command?: string;
  readonly output?: { readonly data: string };
  readonly exitStatus?: { readonly exitCode?: number };
}

export interface AcpBackgroundTerminal {
  readonly type: "terminal";
  readonly terminalId: string;
}

export interface AcpBackgroundSnapshot {
  readonly sessionUpdate: "state_update";
  readonly state: AcpForegroundState;
  readonly background: readonly AcpBackgroundTerminal[];
}

export interface AcpRunningTask {
  readonly task_id: string;
  readonly command?: string;
}

export interface AcpFinishedTask {
  readonly task_id: string;
  readonly command?: string;
  readonly output: string;
  readonly exitCode: number | null;
}

export type AcpTerminalChange = AcpTerminalUpdate | AcpBackgroundSnapshot;

interface SessionTerminals {
  foreground: AcpForegroundState;
  readonly listed: Map<string, string>;
  readonly announced: Set<string>;
  readonly finished: Set<string>;
}

export function finishedTaskOf(message: AgentNS.Message): AcpFinishedTask | undefined {
  const source = message.source;
  if (source?.kind !== "tool" || source.label !== ASYNC_EXEC_TOOL) return undefined;
  const parsed = jsonOf(textOf(message));
  if (parsed === undefined) return undefined;
  const task_id = parsed["task_id"];
  if (typeof task_id !== "string" || task_id === "") return undefined;
  const command = parsed["command"];
  const stdout = parsed["stdout"];
  const stderr = parsed["stderr"];
  const exitCode = parsed["exitCode"];
  const warning = parsed["warning"];
  const output =
    typeof stdout === "string" || typeof stderr === "string"
      ? `${typeof stdout === "string" ? stdout : ""}${typeof stderr === "string" ? stderr : ""}`
      : typeof warning === "string"
        ? warning
        : "";
  return {
    task_id,
    ...(typeof command === "string" ? { command } : {}),
    output,
    exitCode: typeof exitCode === "number" ? exitCode : null,
  };
}

export class AsyncTerminals {
  private readonly sessions = new Map<string, SessionTerminals>();

  noteForeground(session_id: string, state: AcpForegroundState): void {
    this.stateOf(session_id).foreground = state;
  }

  background(session_id: string): readonly AcpBackgroundTerminal[] {
    const session = this.stateOf(session_id);
    return [...session.listed.keys()]
      .filter((task_id) => !session.finished.has(task_id))
      .map((task_id) => ({ type: "terminal" as const, terminalId: task_id }));
  }

  tasks(session_id: string, tasks: readonly AcpRunningTask[]): AcpTerminalChange[] {
    const session = this.stateOf(session_id);
    const updates: AcpTerminalChange[] = [];
    const seen = new Set<string>();

    for (const task of tasks) {
      if (session.finished.has(task.task_id)) continue;
      seen.add(task.task_id);
      if (!session.announced.has(task.task_id)) {
        session.announced.add(task.task_id);
        updates.push({
          sessionUpdate: "terminal_update",
          terminalId: task.task_id,
          ...(task.command === undefined ? {} : { command: task.command }),
        });
      }
      session.listed.set(task.task_id, task.command ?? session.listed.get(task.task_id) ?? "");
    }

    let changed = false;
    for (const [task_id, command] of [...session.listed]) {
      if (seen.has(task_id)) continue;
      if (!session.finished.has(task_id)) {
        session.finished.add(task_id);
        updates.push({
          sessionUpdate: "terminal_update",
          terminalId: task_id,
          ...(command === "" ? {} : { command }),
          exitStatus: {},
        });
      }
      session.listed.delete(task_id);
      changed = true;
    }

    if (changed || updates.length > 0) updates.push(this.snapshot(session_id));
    return updates;
  }

  finish(session_id: string, task: AcpFinishedTask): AcpTerminalChange[] {
    const session = this.stateOf(session_id);
    if (session.finished.has(task.task_id)) return [];
    session.finished.add(task.task_id);
    const command = task.command ?? session.listed.get(task.task_id);
    const removed = session.listed.delete(task.task_id);
    const update: AcpTerminalUpdate = {
      sessionUpdate: "terminal_update",
      terminalId: task.task_id,
      ...(command === undefined || command === "" ? {} : { command }),
      ...(task.output === ""
        ? {}
        : { output: { data: Buffer.from(task.output, "utf8").toString("base64") } }),
      exitStatus: task.exitCode === null ? {} : { exitCode: task.exitCode },
    };
    return removed ? [update, this.snapshot(session_id)] : [update];
  }

  forget(session_id: string): void {
    this.sessions.delete(session_id);
  }

  clear(): void {
    this.sessions.clear();
  }

  private snapshot(session_id: string): AcpBackgroundSnapshot {
    return {
      sessionUpdate: "state_update",
      state: this.stateOf(session_id).foreground,
      background: this.background(session_id),
    };
  }

  private stateOf(session_id: string): SessionTerminals {
    let session = this.sessions.get(session_id);
    if (session === undefined) {
      session = {
        foreground: "idle",
        listed: new Map(),
        announced: new Set(),
        finished: new Set(),
      };
      this.sessions.set(session_id, session);
    }
    return session;
  }
}

function textOf(message: AgentNS.Message): string {
  const content = message.content;
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const section of content) {
    if (section.type === "text") parts.push(section.text);
  }
  return parts.join("");
}

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
