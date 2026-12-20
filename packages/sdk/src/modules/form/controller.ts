import { z } from "zod";

import { formAnswerSchema, formRequestSchema } from "./types.js";
import { mutation, query, type Controller } from "../../app/controller.js";

export const formController = {
  "form.list": query(
    z.object({ sessionId: z.string() }),
    z.array(formRequestSchema),
    ({ sessionId }, { app }) => app.forms.list(sessionId),
  ),
  "form.answer": mutation(
    z.object({ formId: z.string(), answer: formAnswerSchema }),
    formRequestSchema,
    ({ formId, answer }, { app }) => app.forms.answer(formId, answer),
  ),
} as const satisfies Controller;
