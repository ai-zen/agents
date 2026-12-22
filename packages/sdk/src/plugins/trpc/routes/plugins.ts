import { z } from "zod";

import { pluginsResultSchema } from "../../user-plugins/Plugins.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const pluginsRoutes = {
  "plugins.list": hostProcedure
    .input(z.void())
    .output(pluginsResultSchema)
    .query(({ ctx }) => ctx.app.plugins.listing()),
  "plugins.setEnabled": hostProcedure
    .input(z.object({ id: z.string().min(1), enabled: z.boolean() }))
    .output(pluginsResultSchema)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.plugins.setEnabled(input.id, input.enabled);
      return ctx.app.plugins.listing();
    }),
  "plugins.reload": hostProcedure
    .input(z.void())
    .output(pluginsResultSchema)
    .mutation(({ ctx }) => ctx.app.plugins.reload()),
} as const satisfies HostRoutes;
