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

const stateSchema = z.enum(["disconnected", "connecting", "connected", "error"]);

const serversResult = z.object({
  servers: z.array(z.object({ scope: scopeSchema, server: borrowedSchema<McpServer>() })),
});

export const mcpRoutes = {
  "mcp.servers.list": hostProcedure
    .input(z.object({ workspace_id: z.string() }))
    .output(serversResult)
    .query(async ({ input, ctx }) => ({
      servers: await ctx.app.mcp.listServers(input.workspace_id),
    })),
  "mcp.servers.status": hostProcedure
    .input(z.object({ workspace_id: z.string() }))
    .output(
      z.object({
        servers: z.array(
          z.object({
            scope: scopeSchema,
            server: borrowedSchema<McpServer>(),
            state: stateSchema,
          }),
        ),
      }),
    )
    .query(async ({ input, ctx }) => ({
      servers: await ctx.app.mcp.serverStates(input.workspace_id),
    })),
  "mcp.servers.test": hostProcedure
    .input(z.object({ workspace_id: z.string(), server_id: z.string().min(1) }))
    .output(
      z.object({
        server_id: z.string(),
        state: z.literal("connected"),
        tools: z.number(),
        resources: z.number(),
        skills: z.number(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const counts = await ctx.app.mcp.testServer(input.workspace_id, input.server_id);
      return { server_id: input.server_id, state: "connected" as const, ...counts };
    }),
  "mcp.servers.update": hostProcedure
    .input(
      z.object({
        workspace_id: z.string(),
        scope: scopeSchema,
        server: borrowedSchema<McpServer>(),
      }),
    )
    .output(z.object({ server: borrowedSchema<McpServer>() }))
    .mutation(async ({ input, ctx }) => ({
      server: await ctx.app.mcp.saveServer(input.workspace_id, input.scope, input.server),
    })),
  "mcp.servers.delete": hostProcedure
    .input(z.object({ workspace_id: z.string(), scope: scopeSchema, server_id: z.string() }))
    .output(z.object({ changed: z.boolean() }))
    .mutation(async ({ input, ctx }) => ({
      changed: (await ctx.app.mcp.removeServer(input.workspace_id, input.scope, input.server_id))
        .changed,
    })),
} as const satisfies HostRoutes;
