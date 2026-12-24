import { z } from "zod";

import { sessionViewSchema } from "../../session/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const guardRoutes = {
  "session.updateThresholds": hostProcedure
    .input(
      z.object({
        sessionId: z.string(),
        handoffThreshold: z.number().nullable(),
        guardThreshold: z.number().nullable(),
      }),
    )
    .output(z.object({ session: sessionViewSchema }))
    .mutation(async ({ input, ctx }) => {
      ctx.app.guard.updateThresholds(input.sessionId, {
        handoffThreshold: input.handoffThreshold,
        guardThreshold: input.guardThreshold,
      });
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
} as const satisfies HostRoutes;
