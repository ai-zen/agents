import { z } from "zod";

import { dimensionSchema } from "../../../modules/definition/Permissions.js";
import { mentionFileList } from "../../../modules/workspace/mentions.js";
import { workspaceRowSchema } from "../../../modules/workspace/records.js";
import { REREAD_STAGES, reloadWorkspace } from "../../../modules/workspace/reload.js";
import { hostProcedure, type HostRoutes } from "../t.js";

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

export const workspaceRoutes = {
  "workspace.list": hostProcedure
    .input(z.void())
    .output(z.array(workspaceRowSchema))
    .query(({ ctx }) => ctx.app.workspaces.list()),
  "workspace.ensure": hostProcedure
    .input(z.object({ cwd: z.string().min(1), name: z.string().optional() }))
    .output(z.object({ workspace: workspaceRowSchema }))
    .mutation(({ input, ctx }) => ({
      workspace: ctx.app.workspaces.ensure(input.cwd, input.name),
    })),
  "workspace.remove": hostProcedure
    .input(z.object({ workspaceId: z.string().min(1) }))
    .output(
      z.object({
        sessions: z.array(z.string()),
        messages: z.number(),
        inbox: z.number(),
      }),
    )
    .mutation(({ input, ctx }) => ctx.app.workspaces.remove(input.workspaceId)),
  "workspace.rename": hostProcedure
    .input(z.object({ workspaceId: z.string().min(1), name: z.string().min(1) }))
    .output(z.object({ workspace: workspaceRowSchema }))
    .mutation(({ input, ctx }) => ({
      workspace: ctx.app.workspaces.rename(input.workspaceId, input.name),
    })),
  "workspace.files": hostProcedure
    .input(z.object({ workspaceId: z.string().min(1), query: z.string().optional() }))
    .output(
      z.object({
        state: z.enum(["scanning", "ready"]),
        files: z.array(z.string()),
      }),
    )
    .query(({ input, ctx }) => mentionFileList(ctx.app, input.workspaceId, input.query)),
  "workspace.reload": hostProcedure
    .input(z.object({ workspaceId: z.string().min(1) }))
    .output(workspaceReloadOutput)
    .mutation(async ({ input, ctx }) => {
      const report = await reloadWorkspace(ctx.app, input.workspaceId);
      return {
        ...report,
        errors: [...report.errors],
        sources: [...report.sources],
        notRefreshed: [...report.notRefreshed],
      };
    }),
} as const satisfies HostRoutes;
