import { z } from "zod";

import { HostError } from "../../../app/errors.js";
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
        value: z.unknown(),
        layer: z.enum(["user", "workspace"]).optional(),
        workspace_id: z.string().optional(),
      }),
    )
    .output(settingResult)
    .mutation(async ({ input, ctx }) => {
      if (input.value === undefined) {
        throw new HostError(
          "input-invalid",
          ctx.app.translator.t("The input of this call is not valid: a value is required"),
        );
      }
      return {
        setting: await ctx.app.settings.setOne({
          key: input.key,
          value: input.value,
          layer: input.layer,
          workspace_id: input.workspace_id,
        }),
      };
    }),
} as const satisfies HostRoutes;
