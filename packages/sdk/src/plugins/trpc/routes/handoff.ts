import { z } from "zod";

import { sessionWireRowSchema } from "../../../modules/session/records.js";
import { cancelDocument, startDocument } from "../../handoff/Document.js";
import { Handoff } from "../../handoff/Handoff.js";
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
      await startDocument(ctx.app, {
        sessionId: input.sessionId,
        mode: input.mode,
        kind: input.kind,
      });
      return { sessionId: input.sessionId };
    }),
  "handoff.cancel": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(z.object({ sessionId: z.string(), cancelled: z.boolean() }))
    .mutation(({ input, ctx }) => ({
      sessionId: input.sessionId,
      cancelled: cancelDocument(ctx.app, input.sessionId),
    })),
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
      session: Handoff.of(ctx.app).updateAutoHandoff(input.sessionId, input.autoHandoff),
    })),
} as const satisfies HostRoutes;
