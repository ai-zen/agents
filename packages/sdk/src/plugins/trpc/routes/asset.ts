import { z } from "zod";

import { assetRowSchema } from "../../../modules/asset/records.js";
import { assetBytesOf, uploadAsset } from "../../../modules/asset/upload.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const assetRoutes = {
  "asset.get": hostProcedure
    .input(z.object({ assetId: z.string() }))
    .output(z.object({ mime: z.string(), base64: z.string() }))
    .query(({ input, ctx }) => assetBytesOf(ctx.app, input.assetId)),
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
      asset: await uploadAsset(ctx.app, {
        base64: input.base64,
        mime: input.mime,
        name: input.name,
        sessionId: input.sessionId,
      }),
    })),
  "asset.list": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(z.array(assetRowSchema))
    .query(({ input, ctx }) => ctx.app.assets.listBySession(input.sessionId)),
} as const satisfies HostRoutes;
