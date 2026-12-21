import { z } from "zod";

import { serviceOf } from "../../../app/App.js";
import { sessionWireRowSchema } from "../../../modules/session/records.js";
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
      session: serviceOf(ctx.app, "guard").updateThresholds(input.sessionId, {
        handoffThreshold: input.handoffThreshold,
        guardThreshold: input.guardThreshold,
      }),
    })),
} as const satisfies HostRoutes;
