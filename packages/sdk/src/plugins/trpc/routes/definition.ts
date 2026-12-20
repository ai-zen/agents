import { z } from "zod";

import { definitionOrThrow } from "../../../modules/definition/edits.js";
import {
  createDefinition,
  removeDefinition,
  resetDefinition,
  updateDefinition,
} from "../../../modules/definition/writes.js";
import { borrowedSchema } from "../schema.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const definitionDocument = borrowedSchema<Record<string, unknown>>();

const definitionResult = z.object({ definition: definitionDocument });

export const definitionRoutes = {
  "config.agents.list": hostProcedure
    .input(z.void())
    .output(z.array(definitionDocument))
    .query(({ ctx }) => ctx.app.definitions.documents()),
  "config.agents.get": hostProcedure
    .input(z.object({ agentId: z.string() }))
    .output(definitionResult)
    .query(({ input, ctx }) => ({ definition: definitionOrThrow(ctx.app, input.agentId) })),
  "config.agents.create": hostProcedure
    .input(z.object({ definition: definitionDocument }))
    .output(definitionResult)
    .mutation(async ({ input, ctx }) => ({
      definition: await createDefinition(ctx.app, input.definition),
    })),
  "config.agents.update": hostProcedure
    .input(z.object({ agentId: z.string(), change: borrowedSchema<Record<string, unknown>>() }))
    .output(definitionResult)
    .mutation(async ({ input, ctx }) => ({
      definition: await updateDefinition(ctx.app, input.agentId, input.change),
    })),
  "config.agents.delete": hostProcedure
    .input(z.object({ agentId: z.string() }))
    .output(z.object({ agentId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      await removeDefinition(ctx.app, input.agentId);
      return { agentId: input.agentId };
    }),
  "config.agents.reset": hostProcedure
    .input(z.object({ agentId: z.string() }))
    .output(definitionResult)
    .mutation(async ({ input, ctx }) => ({
      definition: await resetDefinition(ctx.app, input.agentId),
    })),
} as const satisfies HostRoutes;
