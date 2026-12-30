import { z } from "zod";

import { formAnswerSchema, formRequestSchema } from "../../form/types.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const formRoutes = {
  "form.list": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(z.object({ forms: z.array(formRequestSchema) }))
    .query(({ input, ctx }) => ({ forms: ctx.app.forms.list(input.session_id) })),
  "form.pending": hostProcedure
    .input(z.void())
    .output(z.object({ forms: z.array(formRequestSchema) }))
    .query(({ ctx }) => ({ forms: ctx.app.forms.pending() })),
  "form.answer": hostProcedure
    .input(z.object({ form_id: z.string(), answer: formAnswerSchema }))
    .output(z.object({ form: formRequestSchema }))
    .mutation(async ({ input, ctx }) => ({
      form: await ctx.app.forms.answer(input.form_id, input.answer),
    })),
} as const satisfies HostRoutes;
