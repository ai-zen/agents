import { z } from "zod";

import { serviceOf } from "../../../app/App.js";
import { sessionWireRowSchema } from "../../../modules/session/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const handoffModeSchema = z.enum(["self", "summary"]);

const handoffKindSchema = z.enum(["document", "swap"]);

export const handoffRoutes = {
  "handoff.start": hostProcedure
    .input(
      z.object({
        sessionId: z.string(),
        mode: handoffModeSchema.optional(),
        kind: handoffKindSchema.optional(),
      }),
    )
    .output(z.object({ sessionId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      await serviceOf(ctx.app, "handoff").startDocument({
        sessionId: input.sessionId,
        mode: input.mode,
        kind: input.kind,
      });
      return { sessionId: input.sessionId };
    }),
  "handoff.cancel": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(z.object({ sessionId: z.string(), cancelled: z.boolean() }))
    .mutation(({ input, ctx }) => {
      const handoff = serviceOf(ctx.app, "handoff");
      return { sessionId: input.sessionId, cancelled: handoff.cancelDocument(input.sessionId) };
    }),
  "handoff.status": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(z.object({ sessionId: z.string(), handingOff: z.boolean() }))
    .query(({ input, ctx }) => ({
      sessionId: input.sessionId,
      handingOff: ctx.app.sessions.isHandingOff(input.sessionId),
    })),
  "session.updateAutoHandoff": hostProcedure
    .input(z.object({ sessionId: z.string(), autoHandoff: z.boolean() }))
    .output(z.object({ session: sessionWireRowSchema }))
    .mutation(({ input, ctx }) => ({
      session: serviceOf(ctx.app, "handoff").updateAutoHandoff(input.sessionId, input.autoHandoff),
    })),
} as const satisfies HostRoutes;
