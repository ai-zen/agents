/**
 * 素材行：身份、内容摘要、类型、名字、大小与尺寸。行形状由 schema 派生，存储与线上读的是同一份。
 *
 * 行里只有「这份字节是什么」，字节自己在按内容寻址的通道上（`Blobs`，键是 `sha256`）。
 */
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
  /**
   * 用户给的那个名字。两档「没有」都收：`null` 是旧版的写法（`AssetRecord.name: string | null`，
   * `reference/agents/packages/host/src/modules/asset/types.ts:20`），`undefined` 是本仓的写法
   * （这一格不出现）。今天写入的一方都不带 `null`，但读的一方按旧版写，`null` 不许被 schema 拒掉。
   */
  name: z.string().nullable().optional(),
  size: z.number(),
  createdAt: z.number(),
  /**
   * 宽高：只给界面排版用（图还没到的时候按比例撑开占位框）。
   *
   * 解不出就是空 —— 只认 PNG 与 JPEG 的文件头，别的格式、字节不够都不去猜（见 `probe.ts`）。
   * 所以这两格是可选的，读的人不要按「一定在」来写。
   */
  width: z.number().optional(),
  height: z.number().optional(),
});

export type AssetRow = z.infer<typeof assetRowSchema>;
