import { z } from "zod";

import { pluginRowSchema, userPluginsListingSchema } from "../../user-plugins/UserPlugins.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const userPluginsRoutes = {
  "userPlugins.list": hostProcedure
    .input(z.void())
    .output(userPluginsListingSchema)
    .query(({ ctx }) => ctx.app.userPlugins.listing()),
  "userPlugins.setEnabled": hostProcedure
    .input(z.object({ plugin_id: z.string().min(1), enabled: z.boolean() }))
    .output(z.object({ plugin: pluginRowSchema }))
    .mutation(async ({ input, ctx }) => ({
      plugin: await ctx.app.userPlugins.setEnabled(input.plugin_id, input.enabled),
    })),
  "userPlugins.reload": hostProcedure
    .input(z.void())
    .output(userPluginsListingSchema)
    .mutation(({ ctx }) => ctx.app.userPlugins.reload()),
} as const satisfies HostRoutes;
