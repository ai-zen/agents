import { z } from "zod";

import { borrowedSchema } from "../schema.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const definitionDocument = borrowedSchema<Record<string, unknown>>();

const definitionResult = z.object({ definition: definitionDocument });

export const definitionRoutes = {
  "config.agents.list": hostProcedure
    .input(z.void())
    .output(z.object({ definitions: z.array(definitionDocument) }))
    .query(({ ctx }) => ({ definitions: ctx.app.definitions.documents() })),
  "config.agents.get": hostProcedure
    .input(z.object({ agentId: z.string() }))
    .output(definitionResult)
    .query(({ input, ctx }) => ({
      definition: ctx.app.definitions.documentOrThrow(input.agentId),
    })),
  "config.agents.create": hostProcedure
    .input(z.object({ definition: definitionDocument }))
    .output(definitionResult)
    .mutation(async ({ input, ctx }) => ({
      definition: await ctx.app.definitions.create(input.definition),
    })),
  "config.agents.update": hostProcedure
    .input(z.object({ agentId: z.string(), change: borrowedSchema<Record<string, unknown>>() }))
    .output(definitionResult)
    .mutation(async ({ input, ctx }) => ({
      definition: await ctx.app.definitions.update(input.agentId, input.change),
    })),
  "config.agents.delete": hostProcedure
    .input(z.object({ agentId: z.string() }))
    .output(z.object({ agentId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      await ctx.app.definitions.remove(input.agentId);
      return { agentId: input.agentId };
    }),
  "config.agents.reset": hostProcedure
    .input(z.object({ agentId: z.string() }))
    .output(definitionResult)
    .mutation(async ({ input, ctx }) => ({
      definition: await ctx.app.definitions.reset(input.agentId),
    })),
} as const satisfies HostRoutes;
