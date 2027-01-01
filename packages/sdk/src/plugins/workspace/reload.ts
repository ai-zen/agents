import { z } from "zod";

import { dimensionSchema, type Dimension } from "../agents/Permissions.js";

const REREAD_STAGES = ["models", "agents"] as const;

export type ReloadStage = (typeof REREAD_STAGES)[number];

const dimensionCounts = z.record(z.enum(dimensionSchema.options), z.number());

const reloadedSourceSchema = z.object({
  id: z.string(),
  counts: dimensionCounts,

  failed: z.boolean(),
});

export const workspaceReloadReportSchema = z.object({
  workspace_id: z.string(),

  cwd: z.string(),

  live: z.boolean(),

  reread: z.object({ models: z.boolean(), agents: z.boolean() }),

  errors: z.array(z.object({ stage: z.enum(REREAD_STAGES), reason: z.string() })),

  sources: z.array(reloadedSourceSchema),

  available: dimensionCounts,

  not_refreshed: z.array(
    z.object({ workspace_id: z.string(), cwd: z.string(), live: z.boolean() }),
  ),
});

export type ReloadCounts = Readonly<Record<Dimension, number>>;

export type ReloadedSource = z.infer<typeof reloadedSourceSchema>;

interface NotRefreshedWorkspace {
  readonly workspace_id: string;
  readonly cwd: string;
  readonly live: boolean;
}

export type WorkspaceReloadReport = z.infer<typeof workspaceReloadReportSchema>;
