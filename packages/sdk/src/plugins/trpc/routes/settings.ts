import { z } from "zod";

import { settingRowSchema } from "../../../modules/settings/Settings.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const settingsResult = z.object({ settings: z.array(settingRowSchema) });

export const settingsRoutes = {
  "settings.get": hostProcedure
    .input(z.object({ workspaceId: z.string().optional() }).optional())
    .output(settingsResult)
    .query(async ({ input, ctx }) => ({
      settings: await ctx.app.settings.rowsOf(input?.workspaceId),
    })),
  "settings.set": hostProcedure
    .input(
      z.object({
        key: z.string(),
        value: z.unknown().refine((one) => one !== undefined, "必须提供 value"),
        layer: z.enum(["user", "workspace"]).optional(),
        workspaceId: z.string().optional(),
      }),
    )
    .output(settingsResult)
    .mutation(async ({ input, ctx }) => ({
      settings: await ctx.app.settings.write({
        key: input.key,
        value: input.value,
        layer: input.layer,
        workspaceId: input.workspaceId,
      }),
    })),
} as const satisfies HostRoutes;
