import { z } from "zod";

import { userPluginsListingSchema } from "../../user-plugins/UserPlugins.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const userPluginsRoutes = {
  "userPlugins.list": hostProcedure
    .input(z.void())
    .output(userPluginsListingSchema)
    .query(({ ctx }) => ctx.app.userPlugins.listing()),
  "userPlugins.setEnabled": hostProcedure
    .input(z.object({ id: z.string().min(1), enabled: z.boolean() }))
    .output(userPluginsListingSchema)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.userPlugins.setEnabled(input.id, input.enabled);
      return ctx.app.userPlugins.listing();
    }),
  "userPlugins.reload": hostProcedure
    .input(z.void())
    .output(userPluginsListingSchema)
    .mutation(({ ctx }) => ctx.app.userPlugins.reload()),
} as const satisfies HostRoutes;
