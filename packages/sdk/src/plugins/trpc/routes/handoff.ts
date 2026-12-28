import { z } from "zod";

import { autoHandoffSchema } from "../../handoff/cells.js";
import { sessionViewSchema } from "../../session/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const handoffModeSchema = z.enum(["self", "summary"]);

const handoffKindSchema = z.enum(["document", "swap"]);

const sessionResult = z.object({ session: sessionViewSchema });

export const handoffRoutes = {
  "handoff.start": hostProcedure
    .input(
      z.object({
        session_id: z.string(),
        mode: handoffModeSchema.optional(),
        kind: handoffKindSchema.optional(),
      }),
    )
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.handoff.startDocument({
        session_id: input.session_id,
        mode: input.mode,
        kind: input.kind,
      });
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
  "handoff.cancel": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      ctx.app.handoff.cancelDocument(input.session_id);
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
  "handoff.status": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(sessionResult)
    .query(async ({ input, ctx }) => ({
      session: await ctx.app.sessions.viewOf(input.session_id),
    })),
  "session.updateAutoHandoff": hostProcedure
    .input(z.object({ session_id: z.string(), auto_handoff: autoHandoffSchema }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      ctx.app.handoff.updateAutoHandoff(input.session_id, input.auto_handoff);
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
} as const satisfies HostRoutes;
