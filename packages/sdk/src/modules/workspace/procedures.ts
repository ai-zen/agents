import { z } from "zod";

import type { App } from "../../app/App.js";
import { dimensionSchema } from "../definition/Permissions.js";
import { procedure, type HandlersOf } from "../../link/Procedures.js";
import { listMentionFiles } from "./mentions.js";
import { workspaceRowSchema } from "./records.js";
import { REREAD_STAGES, reloadWorkspace } from "./reload.js";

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

  notRefreshed: z.array(
    z.object({ workspaceId: z.string(), cwd: z.string(), live: z.boolean() }),
  ),
});

export const workspaceProcedures = {
  "workspace.list": procedure({
    kind: "query",
    input: z.void(),
    output: z.array(workspaceRowSchema),
  }),

  "workspace.ensure": procedure({
    kind: "mutation",
    input: z.object({ cwd: z.string().min(1), name: z.string().optional() }),
    output: z.object({ workspace: workspaceRowSchema }),
  }),

  "workspace.remove": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string().min(1) }),
    output: z.object({
      sessions: z.array(z.string()),
      messages: z.number(),
      inbox: z.number(),
    }),
  }),

  "workspace.rename": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string().min(1), name: z.string().min(1) }),
    output: z.object({ workspace: workspaceRowSchema }),
  }),

  "workspace.files": procedure({
    kind: "query",
    input: z.object({ workspaceId: z.string().min(1), query: z.string().optional() }),
    output: z.object({

      state: z.enum(["scanning", "ready"]),
      files: z.array(z.string()),
    }),
  }),

  "workspace.reload": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string().min(1) }),
    output: workspaceReloadOutput,
  }),
} as const;

export function workspaceHandlers(app: App): HandlersOf<typeof workspaceProcedures> {
  return {
    "workspace.list": () => app.workspaces.list(),

    "workspace.ensure": ({ cwd, name }) => ({ workspace: app.workspaces.ensure(cwd, name) }),

    "workspace.remove": async ({ workspaceId }) => app.workspaces.remove(workspaceId),

    "workspace.rename": ({ workspaceId, name }) => ({
      workspace: app.workspaces.rename(workspaceId, name),
    }),

    "workspace.files": async ({ workspaceId, query }) => {
      const listed = await listMentionFiles(app, workspaceId, query);
      if (listed.state === "scanning") return { state: "scanning", files: [] };

      return { state: "ready", files: [...listed.files] };
    },

    "workspace.reload": async ({ workspaceId }) => {
      const report = await reloadWorkspace(app, workspaceId);
      return {
        ...report,
        errors: [...report.errors],
        sources: [...report.sources],
        notRefreshed: [...report.notRefreshed],
      };
    },
  };
}
