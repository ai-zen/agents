/** 素材行：身份、内容摘要、类型、名字与大小。行形状由 schema 派生，存储与线上读的是同一份。 */
import { z } from "zod";

/**
 * 一行素材。
 *
 * `id` 与 `sha256` 是两格：前者是身份（历史里、素材与端点的关联表里都用它），后者是内容摘要
 * （同一份字节只该有一行，去重靠它）。合并成一处的话，「同一张图被贴了两次」与「两张图内容
 * 恰好相同」就再也分不开了。
 * 这里会出什么错：把 `name` 当成必填 —— 贴进来的图往往没有文件名，缺了它就不该落行。
 */
export const assetRowSchema = z.object({
  id: z.string(),
  sha256: z.string(),
  mime: z.string(),
  name: z.string().optional(),
  size: z.number(),
  createdAt: z.number(),
});

export type AssetRow = z.infer<typeof assetRowSchema>;
