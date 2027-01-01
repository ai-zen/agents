import type { App } from "../../app/App.js";
import { type AskTarget, HandoffAsk } from "./Ask.js";
import { type AutoHandoff } from "./cells.js";
import {
  cancelDocument as cancelHandoffDocument,
  startDocument as startHandoffDocument,
  type HandoffMode,
} from "./Document.js";
import type { SelfHandoffWatch } from "./Gate.js";
import { HandoffGate } from "./Gate.js";
import { type SessionWireRow, sessionWireRowOf } from "../session/records.js";

export type HandoffDeps = Pick<
  App,
  | "sessions"
  | "rows"
  | "store"
  | "notices"
  | "paths"
  | "log"
  | "clock"
  | "ids"
  | "translator"
  | "handoff"
  | "forms"
>;

export interface HandoffStart {
  readonly session_id: string;
  readonly mode?: HandoffMode;
  readonly minHandoffBytes?: number;
}

export class Handoff {
  private readonly gates = new Map<string, HandoffGate>();

  private readonly ask: HandoffAsk;

  constructor(private readonly app: HandoffDeps) {
    this.ask = new HandoffAsk(app);
  }

  hasDeclinedHandoff(session_id: string): boolean {
    return this.ask.hasDeclined(session_id);
  }

  askThenHandoff(target: AskTarget): Promise<void> {
    return this.ask.askThenHandoff(target);
  }

  async startDocument(input: HandoffStart): Promise<{ session_id: string; mode: HandoffMode }> {
    return await startHandoffDocument(this.app, input);
  }

  cancelDocument(session_id: string): boolean {
    return cancelHandoffDocument(this.app, session_id);
  }

  async updateAutoHandoff(session_id: string, auto_handoff: AutoHandoff): Promise<SessionWireRow> {
    const row = await this.app.sessions.patch(session_id, {
      ext: { key: "handoff", changes: { auto_handoff } },
    });
    return sessionWireRowOf(this.app.rows.claims("session"), row);
  }

  arm(session_id: string, handoffPath: string, cwd: string): SelfHandoffWatch {
    const taken = this.gates.get(session_id);
    const gate = taken ?? new HandoffGate();
    if (taken === undefined) this.gates.set(session_id, gate);
    return gate.arm(handoffPath, cwd);
  }

  disarm(session_id: string): void {
    this.gates.get(session_id)?.disarm();
  }

  gateAt(session_id: string): HandoffGate | undefined {
    return this.gates.get(session_id);
  }

  forget(session_id: string): void {
    this.ask.forget(session_id);
    this.gates.delete(session_id);
  }

  forgetAgent(session_id: string): void {
    this.gates.delete(session_id);
  }
}
