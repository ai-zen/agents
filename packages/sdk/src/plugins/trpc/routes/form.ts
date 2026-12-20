import { z } from "zod";

import { formAnswerSchema, formRequestSchema } from "../../../modules/form/types.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const formRoutes = {
  "form.list": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(z.array(formRequestSchema))
    .query(({ input, ctx }) => ctx.app.forms.list(input.sessionId)),
  "form.answer": hostProcedure
    .input(z.object({ formId: z.string(), answer: formAnswerSchema }))
    .output(formRequestSchema)
    .mutation(({ input, ctx }) => ctx.app.forms.answer(input.formId, input.answer)),
} as const satisfies HostRoutes;
