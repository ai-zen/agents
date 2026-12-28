import type { Dimension } from "../agents/Permissions.js";

export const REREAD_STAGES = ["models", "agents"] as const;

export type ReloadStage = (typeof REREAD_STAGES)[number];

export type ReloadCounts = Readonly<Record<Dimension, number>>;

export interface ReloadedSource {
  readonly id: string;
  readonly counts: ReloadCounts;

  readonly failed: boolean;
}

export interface NotRefreshedWorkspace {
  readonly workspace_id: string;
  readonly cwd: string;
  readonly live: boolean;
}

export interface WorkspaceReloadReport {
  readonly workspace_id: string;
  readonly cwd: string;

  readonly live: boolean;
  readonly reread: Readonly<Record<ReloadStage, boolean>>;
  readonly errors: readonly { readonly stage: ReloadStage; readonly reason: string }[];
  readonly sources: readonly ReloadedSource[];
  readonly available: ReloadCounts;

  readonly not_refreshed: readonly NotRefreshedWorkspace[];
}
