import { z } from "zod";

import { settingRowSchema } from "../../settings/Settings.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const settingsResult = z.object({ settings: z.array(settingRowSchema) });

const settingResult = z.object({ setting: settingRowSchema });

export const settingsRoutes = {
  "settings.get": hostProcedure
    .input(z.object({ workspace_id: z.string().optional() }).optional())
    .output(settingsResult)
    .query(async ({ input, ctx }) => ({
      settings: await ctx.app.settings.rowsOf(input?.workspace_id),
    })),
  "settings.set": hostProcedure
    .input(
      z.object({
        key: z.string(),
        value: z.unknown().refine((one) => one !== undefined, "必须提供 value"),
        layer: z.enum(["user", "workspace"]).optional(),
        workspace_id: z.string().optional(),
      }),
    )
    .output(settingResult)
    .mutation(async ({ input, ctx }) => ({
      setting: await ctx.app.settings.setOne({
        key: input.key,
        value: input.value,
        layer: input.layer,
        workspace_id: input.workspace_id,
      }),
    })),
} as const satisfies HostRoutes;
