import type { AgentNS } from "@ai-zen/agents-core";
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
    .input(z.object({ agentId: z.string() }))
    .output(agentResult)
    .query(({ input, ctx }) => ({
      agent: ctx.app.agents.documentOrThrow(input.agentId),
    })),
  "agents.create": hostProcedure
    .input(z.object({ agent: agentDocument }))
    .output(agentResult)
    .mutation(async ({ input, ctx }) => ({
      agent: await ctx.app.agents.create(input.agent),
    })),
  "agents.update": hostProcedure
    .input(z.object({ agentId: z.string(), change: borrowedSchema<Record<string, unknown>>() }))
    .output(agentResult)
    .mutation(async ({ input, ctx }) => ({
      agent: await ctx.app.agents.update(input.agentId, input.change),
    })),
  "agents.delete": hostProcedure
    .input(z.object({ agentId: z.string() }))
    .output(z.object({ changed: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      await ctx.app.agents.remove(input.agentId);
      return { changed: true };
    }),
  "agents.reset": hostProcedure
    .input(z.object({ agentId: z.string() }))
    .output(agentResult)
    .mutation(async ({ input, ctx }) => ({
      agent: await ctx.app.agents.reset(input.agentId),
    })),
  "agents.runOnce": hostProcedure
    .input(
      z.object({
        cwd: z.string().min(1),
        agentId: z.string().min(1),
        content: z.union([z.string(), z.array(borrowedSchema<AgentNS.MessageContentSection>())]),
        messageId: z.string().optional(),
      }),
    )
    .output(z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }))
    .mutation(({ input, ctx }) =>
      ctx.app.sessions.runOneShot({
        ...input,
        ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      }),
    ),
} as const satisfies HostRoutes;
