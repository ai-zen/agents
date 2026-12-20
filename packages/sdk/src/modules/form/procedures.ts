import { z } from "zod";

import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { formAnswerSchema, formRequestSchema } from "./types.js";

export const formProcedures = {
  "form.list": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.array(formRequestSchema),
  }),

  "form.answer": procedure({
    kind: "mutation",
    input: z.object({ formId: z.string(), answer: formAnswerSchema }),
    output: formRequestSchema,
  }),
} as const;

export function formHandlers(app: App): HandlersOf<typeof formProcedures> {
  return {
    "form.list": ({ sessionId }) => app.forms.list(sessionId),
    "form.answer": ({ formId, answer }) => app.forms.answer(formId, answer),
  };
}
