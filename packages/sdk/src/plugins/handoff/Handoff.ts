import type { App } from "../../app/App.js";
import { forgetHandoffAsk } from "./Ask.js";
import {
  extWithHandoff,
  handoffCellsOf,
  type ExtBag,
  type HandoffCells,
} from "./cells.js";
import type { HandoffGates, SelfHandoffWatch } from "./Gate.js";
import { HandoffGate } from "./Gate.js";
import { type SessionWireRow, sessionWireRowOf } from "../../modules/session/records.js";

export type HandoffDeps = Pick<App, "sessions" | "rows">;

export class Handoff implements HandoffGates {

  private readonly gates = new Map<string, HandoffGate>();

  constructor(private readonly app: HandoffDeps) {}

  cellsOf(row: ExtBag | undefined): HandoffCells {
    return handoffCellsOf(row);
  }

  withCells(ext: Record<string, unknown>, changes: Partial<HandoffCells>): Record<string, unknown> {
    return extWithHandoff(ext, changes);
  }

  updateAutoHandoff(sessionId: string, autoHandoff: boolean): SessionWireRow {
    const row = this.app.sessions.patch(sessionId, {
      ext: { key: "handoff", changes: { autoHandoff } },
    });
    return sessionWireRowOf(this.app.rows.claims("session"), row);
  }

  arm(sessionId: string, handoffPath: string, cwd: string): SelfHandoffWatch {
    const taken = this.gates.get(sessionId);
    const gate = taken ?? new HandoffGate();
    if (taken === undefined) this.gates.set(sessionId, gate);
    return gate.arm(handoffPath, cwd);
  }

  disarm(sessionId: string): void {
    this.gates.get(sessionId)?.disarm();
  }

  gateAt(sessionId: string): HandoffGate | undefined {
    return this.gates.get(sessionId);
  }

  forget(sessionId: string): void {
    forgetHandoffAsk(this.app, sessionId);
    this.gates.delete(sessionId);
  }

  forgetAgent(sessionId: string): void {
    this.gates.delete(sessionId);
  }

  static of(app: object): Handoff {
    const cell = (app as { readonly handoff?: unknown }).handoff;
    if (cell === undefined) {
      throw new Error("根上没有 app.handoff：交接这一模块没挂上，拿不到它那一份服务");
    }
    return cell as Handoff;
  }
}
