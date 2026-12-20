import { z } from "zod";

import { sessionWireRowSchema } from "../../modules/session/records.js";
import { Handoff } from "./Handoff.js";
import { cancelDocument, startDocument } from "./Document.js";
import { mutation, query, type Controller } from "../../app/controller.js";

const handoffModeSchema = z.enum(["self", "summary"]);

const handoffKindSchema = z.enum(["document", "swap"]);

export const handoffController = {
  "handoff.start": mutation(
    z.object({
      sessionId: z.string(),
      mode: handoffModeSchema.optional(),
      kind: handoffKindSchema.optional(),
    }),
    z.object({ sessionId: z.string() }),
    async ({ sessionId, mode, kind }, { app }) => {
      await startDocument(app, {
        sessionId,
        ...(mode === undefined ? {} : { mode }),
        ...(kind === undefined ? {} : { kind }),
      });
      return { sessionId };
    },
  ),
  "handoff.cancel": mutation(
    z.object({ sessionId: z.string() }),
    z.object({ sessionId: z.string(), cancelled: z.boolean() }),
    ({ sessionId }, { app }) => ({ sessionId, cancelled: cancelDocument(app, sessionId) }),
  ),
  "handoff.status": query(
    z.object({ sessionId: z.string() }),
    z.object({ sessionId: z.string(), handingOff: z.boolean() }),
    ({ sessionId }, { app }) => ({
      sessionId,
      handingOff: app.sessions.isHandingOff(sessionId),
    }),
  ),
  "session.updateAutoHandoff": mutation(
    z.object({ sessionId: z.string(), autoHandoff: z.boolean() }),
    z.object({ session: sessionWireRowSchema }),
    ({ sessionId, autoHandoff }, { app }) => ({
      session: Handoff.of(app).updateAutoHandoff(sessionId, autoHandoff),
    }),
  ),
} as const satisfies Controller;
