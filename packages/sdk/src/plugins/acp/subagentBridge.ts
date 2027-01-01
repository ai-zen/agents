import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import type { RowChange } from "../session/Sessions.js";
import type { SessionView } from "../session/records.js";
import type { AcpServices } from "./services.js";
import {
  SubagentStates,
  subagentGoneOf,
  subagentUpdateOf,
  type AcpSubagentUpdate,
} from "./subagents.js";

export interface SubagentBridgeDeps {
  readonly services: AcpServices;
  readonly hasStream: (session_id: string) => boolean;
  readonly forward: (frame: unknown) => void;
  readonly enqueue: (task: () => Promise<void>) => void;
}

export class SubagentBridge {
  private readonly states = new SubagentStates();

  constructor(private readonly deps: SubagentBridgeDeps) {}

  forgetSession(session_id: string): void {
    this.states.forgetParent(session_id);
  }

  clear(): void {
    this.states.clear();
  }

  rowChanged(change: RowChange): void {
    if (change.row === null) {
      const parentId = this.states.parentOf(change.session_id);
      if (parentId === undefined || !this.deps.hasStream(parentId)) return;
      this.states.forgetChild(change.session_id);
      this.deps.forward({ session_id: parentId, update: subagentGoneOf(change.session_id) });
      return;
    }
    const parentId = change.row.lineage;
    if (parentId === null || !this.deps.hasStream(parentId)) return;
    this.reportChild(parentId, change.session_id);
  }

  reportChildren(parentId: string): void {
    this.deps.enqueue(async () => {
      try {
        if (!this.deps.hasStream(parentId)) return;
        for (const view of await this.deps.services.sessions.listViews()) {
          if (view.lineage === parentId) await this.send(parentId, view);
        }
      } catch (cause) {
        this.warn('[acp] cannot report the sub-sessions of "{parentId}": {why}', {
          parentId,
          why: describe(cause),
        });
      }
    });
  }

  private reportChild(parentId: string, childId: string): void {
    this.deps.enqueue(async () => {
      try {
        if (!this.deps.hasStream(parentId)) return;
        await this.send(parentId, await this.deps.services.sessions.viewOf(childId));
      } catch (cause) {
        if (cause instanceof HostError && cause.category === "not-found") {
          if (this.states.parentOf(childId) === undefined) return;
          this.states.forgetChild(childId);
          this.deps.forward({ session_id: parentId, update: subagentGoneOf(childId) });
          return;
        }
        this.warn('Cannot report the sub-session "{childId}" of session "{parentId}": {why}', {
          childId,
          parentId,
          why: describe(cause),
        });
      }
    });
  }

  private async send(parentId: string, view: SessionView): Promise<void> {
    const cwd = (await this.deps.services.workspaces.list()).find(
      (one) => one.id === view.workspace_id,
    )?.cwd;
    const update: AcpSubagentUpdate = subagentUpdateOf(view, cwd);
    if (!this.states.advance(parentId, update)) return;
    this.deps.forward({ session_id: parentId, update });
  }

  private warn(text: string, params: Record<string, string | number>): void {
    this.deps.services.log.warn(this.deps.services.translator(text, params));
  }
}
