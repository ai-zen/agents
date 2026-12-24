import { z } from "zod";

import { sessionViewSchema } from "../../session/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const handoffModeSchema = z.enum(["self", "summary"]);

const handoffKindSchema = z.enum(["document", "swap"]);

const sessionResult = z.object({ session: sessionViewSchema });

export const handoffRoutes = {
  "handoff.start": hostProcedure
    .input(
      z.object({
        sessionId: z.string(),
        mode: handoffModeSchema.optional(),
        kind: handoffKindSchema.optional(),
      }),
    )
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.handoff.startDocument({
        sessionId: input.sessionId,
        mode: input.mode,
        kind: input.kind,
      });
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
  "handoff.cancel": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      ctx.app.handoff.cancelDocument(input.sessionId);
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
  "handoff.status": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(sessionResult)
    .query(async ({ input, ctx }) => ({
      session: await ctx.app.sessions.viewOf(input.sessionId),
    })),
  "session.updateAutoHandoff": hostProcedure
    .input(z.object({ sessionId: z.string(), autoHandoff: z.boolean() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      ctx.app.handoff.updateAutoHandoff(input.sessionId, input.autoHandoff);
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
} as const satisfies HostRoutes;
