import { z } from "zod";

import { type HandlersOf, procedure, type ProcedureTable } from "../../link/Procedures.js";
import { sessionWireRowSchema } from "../../modules/session/records.js";
import type { Guard } from "./Guard.js";

export const guardProcedures = {

  "session.updateThresholds": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),
      handoffThreshold: z.number().nullable(),
      guardThreshold: z.number().nullable(),
    }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
} as const satisfies ProcedureTable;

export function guardHandlers(guard: Guard): HandlersOf<typeof guardProcedures> {
  return {
    "session.updateThresholds": ({ sessionId, handoffThreshold, guardThreshold }) => ({
      session: guard.updateThresholds(sessionId, { handoffThreshold, guardThreshold }),
    }),
  };
}
