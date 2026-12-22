import { z } from "zod";

import type { AgentNS } from "@ai-zen/agents-core";

export const assetRowSchema = z.object({
  id: z.string(),
  sha256: z.string(),
  mime: z.string(),

  name: z.string().nullable().optional(),
  size: z.number(),
  createdAt: z.number(),

  width: z.number().optional(),
  height: z.number().optional(),
});

export type AssetRow = z.infer<typeof assetRowSchema>;

export function imageSectionOf(row: AssetRow): AgentNS.AssetImageSection {
  return {
    type: "image",
    assetId: row.id,
    mimeType: row.mime,
    ...(row.width === undefined ? {} : { width: row.width }),
    ...(row.height === undefined ? {} : { height: row.height }),
    ...(row.name === undefined || row.name === null || row.name === "" ? {} : { label: row.name }),
  };
}
