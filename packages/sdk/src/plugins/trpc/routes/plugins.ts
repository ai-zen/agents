import { z } from "zod";

import { hostProcedure, type HostRoutes } from "../t.js";

const pluginRowSchema = z.object({
  id: z.string(),
  origin: z.enum(["factory", "user"]),
  enabled: z.boolean(),
  state: z.enum(["installed", "disabled", "failed"]),
  reason: z.string().optional(),
});

const pluginsResult = z.object({
  plugins: z.array(pluginRowSchema),

  stateError: z.string().optional(),
});

export const pluginsRoutes = {
  "plugins.list": hostProcedure
    .input(z.void())
    .output(pluginsResult)
    .query(({ ctx }) => ctx.app.plugins.listing()),
  "plugins.setEnabled": hostProcedure
    .input(z.object({ id: z.string().min(1), enabled: z.boolean() }))
    .output(pluginsResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.plugins.setEnabled(input.id, input.enabled);
      return ctx.app.plugins.listing();
    }),
  "plugins.reload": hostProcedure
    .input(z.void())
    .output(pluginsResult)
    .mutation(({ ctx }) => ctx.app.plugins.reload()),
} as const satisfies HostRoutes;
