import { z } from "zod";

import { assetRowSchema } from "../../../modules/asset/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const assetRoutes = {
  "asset.get": hostProcedure
    .input(z.object({ assetId: z.string() }))
    .output(z.object({ mime: z.string(), base64: z.string() }))
    .query(({ input, ctx }) => ctx.app.assets.base64Of(input.assetId)),
  "asset.upload": hostProcedure
    .input(
      z.object({
        name: z.string().nullable().optional(),
        mime: z.string(),
        base64: z.string(),
        sessionId: z.string().optional(),
      }),
    )
    .output(z.object({ asset: assetRowSchema }))
    .mutation(async ({ input, ctx }) => ({
      asset: await ctx.app.assets.upload({
        base64: input.base64,
        mime: input.mime,
        name: input.name,
        sessionId: input.sessionId,
      }),
    })),
  "asset.list": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(z.object({ assets: z.array(assetRowSchema) }))
    .query(async ({ input, ctx }) => ({
      assets: await ctx.app.assets.listBySession(input.sessionId),
    })),
} as const satisfies HostRoutes;
