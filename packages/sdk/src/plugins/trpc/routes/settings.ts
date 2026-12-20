import { z } from "zod";

import { settingsRowsOf, writeSetting } from "../../../modules/settings/writes.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const settingRowSchema = z.object({
  key: z.string(),
  type: z.enum(["boolean", "number", "string"]),
  values: z.array(z.string()).optional(),
  range: z.object({ min: z.number().optional(), max: z.number().optional() }).optional(),
  choices: z.enum(["agents", "models", "imageModels"]).optional(),
  default: z.unknown(),
  label: z.string(),
  value: z.unknown(),
  layer: z.enum(["workspace", "user", "default"]),
});

const settingsResult = z.object({ settings: z.array(settingRowSchema) });

export const settingsRoutes = {
  "settings.get": hostProcedure
    .input(z.object({ workspaceId: z.string().optional() }).optional())
    .output(settingsResult)
    .query(async ({ input, ctx }) => ({
      settings: await settingsRowsOf(ctx.app, input?.workspaceId),
    })),
  "settings.set": hostProcedure
    .input(
      z.object({
        key: z.string(),
        value: z.unknown().refine((one) => one !== undefined, "value is required"),
        layer: z.enum(["user", "workspace"]).optional(),
        workspaceId: z.string().optional(),
      }),
    )
    .output(settingsResult)
    .mutation(async ({ input, ctx }) => ({
      settings: await writeSetting(ctx.app, {
        key: input.key,
        value: input.value,
        layer: input.layer,
        workspaceId: input.workspaceId,
      }),
    })),
} as const satisfies HostRoutes;
