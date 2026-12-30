import { z } from "zod";

import { dimensionSchema } from "../../agents/Permissions.js";
import { workspaceRowSchema } from "../../workspace/records.js";
import { REREAD_STAGES } from "../../workspace/reload.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const dimensionCounts = z.record(z.enum(dimensionSchema.options), z.number());

const workspaceReloadOutput = z.object({
  workspace_id: z.string(),

  cwd: z.string(),

  live: z.boolean(),

  reread: z.object({ models: z.boolean(), agents: z.boolean() }),

  errors: z.array(z.object({ stage: z.enum(REREAD_STAGES), reason: z.string() })),

  sources: z.array(
    z.object({
      id: z.string(),
      counts: dimensionCounts,

      failed: z.boolean(),
    }),
  ),

  available: dimensionCounts,

  not_refreshed: z.array(
    z.object({ workspace_id: z.string(), cwd: z.string(), live: z.boolean() }),
  ),
});

export const workspaceRoutes = {
  "workspace.list": hostProcedure
    .input(z.void())
    .output(z.object({ workspaces: z.array(workspaceRowSchema) }))
    .query(async ({ ctx }) => ({ workspaces: await ctx.app.workspaces.list() })),
  "workspace.ensure": hostProcedure
    .input(z.object({ cwd: z.string().min(1), name: z.string().optional() }))
    .output(z.object({ workspace: workspaceRowSchema }))
    .mutation(async ({ input, ctx }) => ({
      workspace: await ctx.app.workspaces.ensure(input.cwd, input.name),
    })),
  "workspace.remove": hostProcedure
    .input(z.object({ workspace_id: z.string().min(1) }))
    .output(
      z.object({
        sessions: z.array(z.string()),
        message_count: z.number(),
        inbox_count: z.number(),
      }),
    )
    .mutation(({ input, ctx }) => ctx.app.workspaces.remove(input.workspace_id)),
  "workspace.rename": hostProcedure
    .input(z.object({ workspace_id: z.string().min(1), name: z.string().min(1) }))
    .output(z.object({ workspace: workspaceRowSchema }))
    .mutation(async ({ input, ctx }) => ({
      workspace: await ctx.app.workspaces.rename(input.workspace_id, input.name),
    })),
  "workspace.files": hostProcedure
    .input(z.object({ workspace_id: z.string().min(1), query: z.string().optional() }))
    .output(
      z.object({
        state: z.enum(["scanning", "ready"]),
        files: z.array(z.string()),
      }),
    )
    .query(({ input, ctx }) => ctx.app.workspaces.mentionFileList(input.workspace_id, input.query)),
  "workspace.reload": hostProcedure
    .input(
      z.object({
        workspace_id: z.string().min(1),
        tool_change: z.enum(["refresh", "hint"]).optional(),
      }),
    )
    .output(workspaceReloadOutput)
    .mutation(async ({ input, ctx }) => {
      const report = await ctx.app.workspaces.reload(input.workspace_id, {
        ...(input.tool_change === undefined ? {} : { tool_change: input.tool_change }),
      });
      return {
        ...report,
        errors: [...report.errors],
        sources: [...report.sources],
        not_refreshed: [...report.not_refreshed],
      };
    }),
} as const satisfies HostRoutes;
