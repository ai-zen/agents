import { z } from "zod";

import { borrowedSchema } from "../schema.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const agentDocument = borrowedSchema<Record<string, unknown>>();

const agentResult = z.object({ agent: agentDocument });

export const agentsRoutes = {
  "agents.list": hostProcedure
    .input(z.void())
    .output(z.object({ agents: z.array(agentDocument) }))
    .query(({ ctx }) => ({ agents: ctx.app.agents.documents() })),
  "agents.get": hostProcedure
    .input(z.object({ agent_id: z.string() }))
    .output(agentResult)
    .query(({ input, ctx }) => ({
      agent: ctx.app.agents.documentOrThrow(input.agent_id),
    })),
  "agents.create": hostProcedure
    .input(z.object({ agent: agentDocument }))
    .output(agentResult)
    .mutation(async ({ input, ctx }) => ({
      agent: await ctx.app.agents.create(input.agent),
    })),
  "agents.update": hostProcedure
    .input(z.object({ agent_id: z.string(), change: borrowedSchema<Record<string, unknown>>() }))
    .output(agentResult)
    .mutation(async ({ input, ctx }) => ({
      agent: await ctx.app.agents.update(input.agent_id, input.change),
    })),
  "agents.delete": hostProcedure
    .input(z.object({ agent_id: z.string() }))
    .output(z.object({ changed: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      await ctx.app.agents.remove(input.agent_id);
      return { changed: true };
    }),
  "agents.reset": hostProcedure
    .input(z.object({ agent_id: z.string() }))
    .output(agentResult)
    .mutation(async ({ input, ctx }) => ({
      agent: await ctx.app.agents.reset(input.agent_id),
    })),
} as const satisfies HostRoutes;
