import { z } from "zod";

import { sessionViewSchema } from "../../session/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const guardRoutes = {
  "session.updateThresholds": hostProcedure
    .input(
      z.object({
        session_id: z.string(),
        handoff_threshold: z.number().nullable(),
        guard_threshold: z.number().nullable(),
      }),
    )
    .output(z.object({ session: sessionViewSchema }))
    .mutation(async ({ input, ctx }) => {
      await ctx.app.guard.updateThresholds(input.session_id, {
        handoff_threshold: input.handoff_threshold,
        guard_threshold: input.guard_threshold,
      });
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
} as const satisfies HostRoutes;
