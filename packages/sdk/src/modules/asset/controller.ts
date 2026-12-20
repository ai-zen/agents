import { z } from "zod";

import { assetRowSchema } from "./records.js";
import { assetBytesOf, uploadAsset } from "./upload.js";
import { mutation, query, type Controller } from "../../app/controller.js";

export const assetController = {
  "asset.get": query(
    z.object({ assetId: z.string() }),
    z.object({ mime: z.string(), base64: z.string() }),
    ({ assetId }, { app }) => assetBytesOf(app, assetId),
  ),
  "asset.upload": mutation(
    z.object({
      name: z.string().nullable().optional(),
      mime: z.string(),
      base64: z.string(),
      sessionId: z.string().optional(),
    }),
    z.object({ asset: assetRowSchema }),
    async ({ base64, mime, name, sessionId }, { app }) => ({
      asset: await uploadAsset(app, { base64, mime, name, sessionId }),
    }),
  ),
  "asset.list": query(
    z.object({ sessionId: z.string() }),
    z.array(assetRowSchema),
    async ({ sessionId }, { app }) => app.assets.listBySession(sessionId),
  ),
} as const satisfies Controller;
