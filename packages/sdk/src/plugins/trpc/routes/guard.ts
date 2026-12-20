import { z } from "zod";

import { sessionWireRowSchema } from "../../../modules/session/records.js";
import { Guard } from "../../guard/Guard.js";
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
    .output(z.object({ session: sessionWireRowSchema }))
    .mutation(({ input, ctx }) => ({
      session: Guard.of(ctx.app).updateThresholds(input.sessionId, {
        handoffThreshold: input.handoffThreshold,
        guardThreshold: input.guardThreshold,
      }),
    })),
} as const satisfies HostRoutes;
