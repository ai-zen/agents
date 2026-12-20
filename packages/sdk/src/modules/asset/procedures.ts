import { z } from "zod";

import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { assetRowSchema } from "./records.js";
import { assetBytesOf, uploadAsset } from "./upload.js";

export const assetProcedures = {

  "asset.get": procedure({
    kind: "query",
    input: z.object({ assetId: z.string() }),
    output: z.object({ mime: z.string(), base64: z.string() }),
  }),

  "asset.upload": procedure({
    kind: "mutation",
    input: z.object({
      name: z.string().nullable().optional(),
      mime: z.string(),
      base64: z.string(),
      sessionId: z.string().optional(),
    }),
    output: z.object({ asset: assetRowSchema }),
  }),

  "asset.list": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.array(assetRowSchema),
  }),
} as const;

export function assetHandlers(app: App): HandlersOf<typeof assetProcedures> {
  return {

    "asset.get": ({ assetId }) => assetBytesOf(app, assetId),

    "asset.upload": async ({ base64, mime, name, sessionId }) => ({
      asset: await uploadAsset(app, { base64, mime, name, sessionId }),
    }),

    "asset.list": async ({ sessionId }) => app.assets.listBySession(sessionId),
  };
}
