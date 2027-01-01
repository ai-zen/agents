import type { App } from "../../app/App.js";
import { DEFAULT_HANDOFF_LINE, handoffCellsOf } from "./cells.js";

export type ThresholdsDeps = Pick<App, "sessions" | "agents">;

export interface ThresholdTarget {
  readonly session_id: string;
  readonly agent_id: string;
}

export interface ThresholdLines {
  readonly handoff: number;
  readonly guard: number | null;
}

export async function thresholdsOf(
  app: ThresholdsDeps,
  target: ThresholdTarget,
): Promise<ThresholdLines> {
  const row = await app.sessions.row(target.session_id);
  const cells = handoffCellsOf(row);

  const declared = app.agents.get(row?.agent_id ?? target.agent_id);

  return {
    handoff: cells.handoff_threshold ?? declared?.handoff_threshold ?? DEFAULT_HANDOFF_LINE,
    guard: cells.guard_threshold ?? declared?.guard_threshold ?? null,
  };
}
