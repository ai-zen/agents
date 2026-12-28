import type { App } from "../../app/App.js";
import type { SessionRow } from "../session/records.js";
import { DEFAULT_HANDOFF_LINE, handoffCellsOf } from "./cells.js";

export interface SessionRowReader {
  row(id: string): SessionRow | undefined;
}

export type ThresholdsDeps = Pick<App, "agents"> & { readonly rows: SessionRowReader };

export interface ThresholdTarget {
  readonly session_id: string;
  readonly agent_id: string;
}

export interface ThresholdLines {
  readonly handoff: number;
  readonly guard: number | null;
}

export function thresholdsOf(app: ThresholdsDeps, target: ThresholdTarget): ThresholdLines {
  const row = app.rows.row(target.session_id);
  const cells = handoffCellsOf(row);

  const declared = app.agents.get(row?.agent_id ?? target.agent_id);

  return {
    handoff: cells.handoff_threshold ?? declared?.handoff_threshold ?? DEFAULT_HANDOFF_LINE,
    guard: cells.guard_threshold ?? declared?.guard_threshold ?? null,
  };
}
