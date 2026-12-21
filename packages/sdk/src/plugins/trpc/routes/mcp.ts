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
  "config.mcp.list": hostProcedure
    .input(z.object({ workspaceId: z.string() }))
    .output(serversResult)
    .query(async ({ input, ctx }) => {
      const mcp = ctx.app.mcp;
      if (mcp === undefined) {
        throw new Error("根上没有 app.mcp：mcp 模块未加载，无法获取其服务");
      }
      return { servers: await mcp.listServers(input.workspaceId) };
    }),
  "config.mcp.update": hostProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        scope: scopeSchema,
        server: borrowedSchema<McpServer>(),
      }),
    )
    .output(serversResult)
    .mutation(async ({ input, ctx }) => {
      const mcp = ctx.app.mcp;
      if (mcp === undefined) {
        throw new Error("根上没有 app.mcp：mcp 模块未加载，无法获取其服务");
      }
      return { servers: await mcp.saveServer(input.workspaceId, input.scope, input.server) };
    }),
  "config.mcp.delete": hostProcedure
    .input(z.object({ workspaceId: z.string(), scope: scopeSchema, name: z.string() }))
    .output(serversResult)
    .mutation(async ({ input, ctx }) => {
      const mcp = ctx.app.mcp;
      if (mcp === undefined) {
        throw new Error("根上没有 app.mcp：mcp 模块未加载，无法获取其服务");
      }
      return { servers: await mcp.removeServer(input.workspaceId, input.scope, input.name) };
    }),
} as const satisfies HostRoutes;
