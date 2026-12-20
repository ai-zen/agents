import type { App } from "../../app/App.js";
import type { SessionRow } from "../../modules/session/records.js";
import { DEFAULT_HANDOFF_LINE, handoffCellsOf } from "./cells.js";

export interface SessionRowReader {
  row(id: string): SessionRow | undefined;
}

export type ThresholdsDeps = Pick<App, "definitions"> & { readonly rows: SessionRowReader };

export interface ThresholdTarget {
  readonly sessionId: string;
  readonly agentId: string;
}

export interface ThresholdLines {
  readonly handoff: number;
  readonly guard: number | null;
}

export function thresholdsOf(app: ThresholdsDeps, target: ThresholdTarget): ThresholdLines {
  const row = app.rows.row(target.sessionId);
  const cells = handoffCellsOf(row);

  const declared = app.definitions.get(row?.agentId ?? target.agentId);

  return {
    handoff: cells.handoffThreshold ?? declared?.handoffThreshold ?? DEFAULT_HANDOFF_LINE,
    guard: cells.guardThreshold ?? declared?.guardThreshold ?? null,
  };
}
