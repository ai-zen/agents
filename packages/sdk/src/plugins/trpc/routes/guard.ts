import { z } from "zod";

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
    .mutation(({ input, ctx }) => {
      const guard = ctx.app.guard;
      if (guard === undefined) throw new Error("guard 插件未安装：无法获取其服务");
      return {
        session: guard.updateThresholds(input.sessionId, {
          handoffThreshold: input.handoffThreshold,
          guardThreshold: input.guardThreshold,
        }),
      };
    }),
} as const satisfies HostRoutes;
