import { z } from "zod";

import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { sessionWireRowSchema } from "../../modules/session/records.js";
import { Handoff } from "./Handoff.js";
import { cancelDocument, startDocument } from "./Document.js";

const handoffModeSchema = z.enum(["self", "summary"]);

const handoffKindSchema = z.enum(["document", "swap"]);

export const handoffProcedures = {

  "handoff.start": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),
      mode: handoffModeSchema.optional(),
      kind: handoffKindSchema.optional(),
    }),
    output: z.object({ sessionId: z.string() }),
  }),

  "handoff.cancel": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string(), cancelled: z.boolean() }),
  }),

  "handoff.status": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string(), handingOff: z.boolean() }),
  }),

  "session.updateAutoHandoff": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string(), autoHandoff: z.boolean() }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
} as const;

export function handoffHandlers(app: App): HandlersOf<typeof handoffProcedures> {
  return {

    "handoff.start": async ({ sessionId, mode, kind }) => {
      await startDocument(app, {
        sessionId,
        ...(mode === undefined ? {} : { mode }),
        ...(kind === undefined ? {} : { kind }),
      });
      return { sessionId };
    },

    "handoff.cancel": ({ sessionId }) => ({ sessionId, cancelled: cancelDocument(app, sessionId) }),

    "handoff.status": ({ sessionId }) => ({
      sessionId,
      handingOff: app.sessions.isHandingOff(sessionId),
    }),

    "session.updateAutoHandoff": ({ sessionId, autoHandoff }) => ({
      session: Handoff.of(app).updateAutoHandoff(sessionId, autoHandoff),
    }),
  };
}
