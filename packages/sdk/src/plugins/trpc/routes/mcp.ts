import { z } from "zod";

import { serviceOf } from "../../../app/App.js";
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
  "config.mcp.list": hostProcedure
    .input(z.object({ workspaceId: z.string() }))
    .output(serversResult)
    .query(async ({ input, ctx }) => ({
      servers: await serviceOf(ctx.app, "mcp").listServers(input.workspaceId),
    })),
  "config.mcp.update": hostProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        scope: scopeSchema,
        server: borrowedSchema<McpServer>(),
      }),
    )
    .output(serversResult)
    .mutation(async ({ input, ctx }) => ({
      servers: await serviceOf(ctx.app, "mcp").saveServer(
        input.workspaceId,
        input.scope,
        input.server,
      ),
    })),
  "config.mcp.delete": hostProcedure
    .input(z.object({ workspaceId: z.string(), scope: scopeSchema, name: z.string() }))
    .output(serversResult)
    .mutation(async ({ input, ctx }) => ({
      servers: await serviceOf(ctx.app, "mcp").removeServer(
        input.workspaceId,
        input.scope,
        input.name,
      ),
    })),
} as const satisfies HostRoutes;
