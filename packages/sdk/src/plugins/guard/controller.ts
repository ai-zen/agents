import { z } from "zod";

import { mutation, type Controller } from "../../app/controller.js";
import { sessionWireRowSchema } from "../../modules/session/records.js";
import type { Guard } from "./Guard.js";

export const guardController = {
  "session.updateThresholds": mutation(
    z.object({
      sessionId: z.string(),
      handoffThreshold: z.number().nullable(),
      guardThreshold: z.number().nullable(),
    }),
    z.object({ session: sessionWireRowSchema }),
    ({ sessionId, handoffThreshold, guardThreshold }, { app }) => ({
      session: serviceOf(app).updateThresholds(sessionId, { handoffThreshold, guardThreshold }),
    }),
  ),
} as const satisfies Controller;

function serviceOf(app: import("../../app/App.js").App): Guard {
  const service = app.module<Guard>("guard");
  if (service === undefined) throw new Error("guard 插件还没装：取不到它的服务");
  return service;
}
