import { z } from "zod";

import type { McpServer } from "../../mcp/records.js";
import { borrowedSchema } from "../schema.js";
import { hostProcedure, type HostRoutes } from "../t.js";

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

export const mcpRoutes = {
  "mcp.servers.list": hostProcedure
    .input(z.object({ workspaceId: z.string() }))
    .output(serversResult)
    .query(async ({ input, ctx }) => ({
      servers: await ctx.app.mcp.listServers(input.workspaceId),
    })),
  "mcp.servers.update": hostProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        scope: scopeSchema,
        server: borrowedSchema<McpServer>(),
      }),
    )
    .output(serversResult)
    .mutation(async ({ input, ctx }) => ({
      servers: await ctx.app.mcp.saveServer(input.workspaceId, input.scope, input.server),
    })),
  "mcp.servers.delete": hostProcedure
    .input(z.object({ workspaceId: z.string(), scope: scopeSchema, name: z.string() }))
    .output(serversResult)
    .mutation(async ({ input, ctx }) => ({
      servers: await ctx.app.mcp.removeServer(input.workspaceId, input.scope, input.name),
    })),
} as const satisfies HostRoutes;
