import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { Mcp } from "./Mcp.js";
import { HostError } from "../../link/hostError.js";
import type { McpEntry, McpServer, McpWriteResult } from "./records.js";

const scopeSchema = z.enum([
  "workspace",
  "workspaceAiZen",
  "workspaceAgents",
  "user",
  "userAgents",
]);

const serversResult = z.object({
  servers: z.array(z.object({ scope: scopeSchema, server: borrowedSchema<McpServer>() })),
});

export const mcpProcedures = {

  "config.mcp.list": procedure({
    kind: "query",
    input: z.object({ workspaceId: z.string() }),
    output: serversResult,
  }),

  "config.mcp.update": procedure({
    kind: "mutation",
    input: z.object({
      workspaceId: z.string(),
      scope: scopeSchema,
      server: borrowedSchema<McpServer>(),
    }),
    output: serversResult,
  }),

  "config.mcp.delete": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string(), scope: scopeSchema, name: z.string() }),
    output: serversResult,
  }),
} as const;

export type McpProcedureDeps = Pick<App, "workspaces" | "module">;

export function mcpHandlers(app: McpProcedureDeps): HandlersOf<typeof mcpProcedures> {
  return {

    "config.mcp.list": async ({ workspaceId }) =>
      listed(await Mcp.of(app).config.entries(cwdOf(app, workspaceId))),

    "config.mcp.update": async ({ workspaceId, scope, server }) => {
      const { config } = Mcp.of(app);
      const cwd = cwdOf(app, workspaceId);
      accept(await config.save(cwd, scope, server));
      return listed(await config.entries(cwd));
    },

    "config.mcp.delete": async ({ workspaceId, scope, name }) => {
      const { config } = Mcp.of(app);
      const cwd = cwdOf(app, workspaceId);
      accept(await config.remove(cwd, scope, name));
      return listed(await config.entries(cwd));
    },
  };
}

function cwdOf(app: McpProcedureDeps, workspaceId: string): string {
  const row = app.workspaces.row(workspaceId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "workspace-missing",
      `读不出项目「${workspaceId}」的 MCP 配置：库上没有这一行`,
      { entity: "workspace", workspaceId },
    );
  }
  return row.cwd;
}

function listed(entries: readonly McpEntry[]): z.infer<typeof serversResult> {
  return { servers: entries.map((entry) => ({ scope: entry.layer, server: entry.server })) };
}

function accept(result: McpWriteResult): void {
  if (result.ok) return;
  switch (result.reason) {
    case "not-writable":
      throw new HostError("unsupported", "mcp-layer-not-writable", result.message, {
        path: result.path,
        reason: result.reason,
      });
    case "not-found":
      throw new HostError("not-found", "mcp-server-missing", result.message, {
        path: result.path,
        reason: result.reason,
      });
    case "unreadable":
      throw new HostError("invalid-params", "mcp-config-unreadable", result.message, {
        path: result.path,
        reason: result.reason,
      });
  }
}
