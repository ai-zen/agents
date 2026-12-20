import type { SessionView } from "../modules/session/records.js";

export interface AcpSubagentUpdate {
  readonly sessionUpdate: "subagent_update";

  readonly sessionId: string;
  readonly title?: string;
  readonly cwd?: string;
  readonly state: AcpSubagentState | null;
}

export type AcpSubagentState =
  | { readonly state: "running" }
  | { readonly state: "idle" }
  | { readonly state: "_pending" }
  | { readonly state: "unknown" };

export function subagentUpdateOf(
  view: SessionView,
  cwd: string | undefined,
): AcpSubagentUpdate {
  return {
    sessionUpdate: "subagent_update",
    sessionId: view.id,
    title: view.name,
    ...(cwd === undefined ? {} : { cwd }),
    state: stateOf(view),
  };
}

export function subagentGoneOf(childId: string): AcpSubagentUpdate {
  return { sessionUpdate: "subagent_update", sessionId: childId, state: null };
}

function stateOf(view: SessionView): AcpSubagentState {
  if (!view.alive) return { state: "unknown" };
  if (view.state === "working") return { state: "running" };
  if (view.state === "pending") return { state: "_pending" };
  if (view.state === "idle") return { state: "idle" };
  return { state: "unknown" };
}

export class SubagentStates {
  private readonly sent = new Map<string, { readonly parent: string; readonly line: string }>();

  advance(parentId: string, update: AcpSubagentUpdate): boolean {
    const line = JSON.stringify(update);
    const last = this.sent.get(update.sessionId);
    if (last !== undefined && last.parent === parentId && last.line === line) return false;
    this.sent.set(update.sessionId, { parent: parentId, line });
    return true;
  }

  parentOf(childId: string): string | undefined {
    return this.sent.get(childId)?.parent;
  }

  forgetChild(childId: string): void {
    this.sent.delete(childId);
  }

  forgetParent(parentId: string): void {
    for (const [childId, one] of [...this.sent]) {
      if (one.parent === parentId) this.sent.delete(childId);
    }
  }

  clear(): void {
    this.sent.clear();
  }
}
