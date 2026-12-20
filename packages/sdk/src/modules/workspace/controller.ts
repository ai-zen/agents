import { z } from "zod";

import { dimensionSchema } from "../definition/Permissions.js";
import { listMentionFiles } from "./mentions.js";
import { workspaceRowSchema } from "./records.js";
import { REREAD_STAGES, reloadWorkspace } from "./reload.js";
import { mutation, query, type Controller } from "../../app/controller.js";

const dimensionCounts = z.record(z.enum(dimensionSchema.options), z.number());

const workspaceReloadOutput = z.object({
  workspaceId: z.string(),

  cwd: z.string(),

  live: z.boolean(),

  reread: z.object({ config: z.boolean(), definitions: z.boolean() }),

  errors: z.array(z.object({ stage: z.enum(REREAD_STAGES), reason: z.string() })),

  sources: z.array(
    z.object({
      id: z.string(),
      counts: dimensionCounts,

      failed: z.boolean(),
    }),
  ),

  available: dimensionCounts,

  notRefreshed: z.array(z.object({ workspaceId: z.string(), cwd: z.string(), live: z.boolean() })),
});

export const workspaceController = {
  "workspace.list": query(z.void(), z.array(workspaceRowSchema), (_input, { app }) =>
    app.workspaces.list(),
  ),
  "workspace.ensure": mutation(
    z.object({ cwd: z.string().min(1), name: z.string().optional() }),
    z.object({ workspace: workspaceRowSchema }),
    ({ cwd, name }, { app }) => ({ workspace: app.workspaces.ensure(cwd, name) }),
  ),
  "workspace.remove": mutation(
    z.object({ workspaceId: z.string().min(1) }),
    z.object({
      sessions: z.array(z.string()),
      messages: z.number(),
      inbox: z.number(),
    }),
    async ({ workspaceId }, { app }) => app.workspaces.remove(workspaceId),
  ),
  "workspace.rename": mutation(
    z.object({ workspaceId: z.string().min(1), name: z.string().min(1) }),
    z.object({ workspace: workspaceRowSchema }),
    ({ workspaceId, name }, { app }) => ({
      workspace: app.workspaces.rename(workspaceId, name),
    }),
  ),
  "workspace.files": query(
    z.object({ workspaceId: z.string().min(1), query: z.string().optional() }),
    z.object({
      state: z.enum(["scanning", "ready"]),
      files: z.array(z.string()),
    }),
    async ({ workspaceId, query }, { app }) => {
      const listed = await listMentionFiles(app, workspaceId, query);
      if (listed.state === "scanning") return { state: "scanning" as const, files: [] };

      return { state: "ready" as const, files: [...listed.files] };
    },
  ),
  "workspace.reload": mutation(
    z.object({ workspaceId: z.string().min(1) }),
    workspaceReloadOutput,
    async ({ workspaceId }, { app }) => {
      const report = await reloadWorkspace(app, workspaceId);
      return {
        ...report,
        errors: [...report.errors],
        sources: [...report.sources],
        notRefreshed: [...report.notRefreshed],
      };
    },
  ),
} as const satisfies Controller;
