/**
 * 素材域的那两条过程：客户端把一份字节交上来，交回拼消息时要的那一行；以及按 id 取回一份字节。
 *
 * 粘贴、拖拽、`@` 引用三条路最后都落到这一条上 —— 客户端只负责「把本地的那份读成字节」，
 * 上限、去重、宽高全在宿主这一侧（`prd/09-attachments.md`：「宿主提供上传入口，粘贴只是客户端
 * 那一半；两条路上限与数值一致」）。
 *
 * 名字与入参形状照旧版线上那一条（`reference/agents/packages/host/src/modules/api/asset.ts:58-94`，
 * tRPC 路由器 `asset` 那一组的 `upload`）：`asset.upload`、`{ base64, mime, name? }`。这条通道是
 * JSON，没有二进制类型，一次编码的代价小于为上传另开一条通道。
 *
 * 出参是 `{ asset }`，与旧版逐字同形：客户端把 `asset.id` 放进 `{ type: "image", assetId }` 那一格，
 * `asset.mime` 放进 `mimeType`。`sha256` 跟着出去是因为客户端要能认「两次上传是不是同一份字节」——
 * 去重命中时回来的行是第一次那一份，靠 id 认不出来。不另给一格 `assetId`：同一件事在一份出参里
 * 写两个名字，两个名字迟早就不是同一个值。
 *
 * 两件事本身（上限那道门、端点怎么解、哪一种「不在」）在 `asset/upload.ts` 里：ACP 那一层的
 * `session/prompt` 也把图块落到同一条路上，两个出口调的是同一份。
 */
import { z } from "zod";

import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { assetRowSchema } from "./records.js";
import { assetBytesOf, uploadAsset } from "./upload.js";

export const assetProcedures = {
  /**
   * 按 id 取字节：历史与流里只有 `{ type: "image", assetId }`，一个字节都不带（见
   * `session/updates.ts` 的 `imageBlockSchema`），客户端显示那一张图靠的就是这一条。
   *
   * 形状与旧版逐字同形（`reference/agents/packages/host/src/modules/api/asset.ts:50-56` 的
   * `get`：入参 `{ assetId: z.string() }`，出参 `{ mime: z.string(), base64: z.string() }`；
   * 客户端那一侧是 `reference/agents/packages/client/src/asset.ts:129-140` 的 `getAsset`）。
   * 出参不收进一个 `asset` 里：旧版就是这么两格平铺，客户端解构的是 `const { mime, base64 }`。
   * `assetId` 那一格没有 `min(1)`：旧版是裸的 `z.string()`，这一格只按「哪一份」认，空串的
   * 结局与该 id 不存在是同一句 `not-found`。
   */
  "asset.get": procedure({
    kind: "query",
    input: z.object({ assetId: z.string() }),
    output: z.object({ mime: z.string(), base64: z.string() }),
  }),
  /**
   * 交一份字节。`name` 那两档与旧版一致（`string | null | undefined`）：粘贴进来的图没有文件名，
   * 客户端两种「没有」都交得上来。
   *
   * `sessionId` 是**可选**的一格（后加的，加法）：这一段的模型指着哪台端点，就用那一台。
   * 不给就是此刻不知道端点（见 `asset/upload.ts` 的 `uploadAsset`）。
   */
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
  /**
   * 这一段会话用过的素材行。
   *
   * 名字与形状照旧版（`reference/agents/packages/host/src/modules/api/asset.ts:96-99`）：入参
   * `{ sessionId: z.string() }`（裸的），出参是素材行的数组。旧版那一份行形状是
   * `{ id, sha256, mime, name(nullable), createdAt, width?, height? }`（`asset.ts:20-28`），本仓的
   * `assetRowSchema` 比它多一格 `size`（素材域那一行的立身之本，`records.ts:26`）：多给一格对旧
   * 客户端无害，少给一格才是客户端安静地少一个字段 —— 所以这里直接用本仓那一份，不另抄一份更窄的。
   */
  "asset.list": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.array(assetRowSchema),
  }),
} as const;

export function assetHandlers(app: App): HandlersOf<typeof assetProcedures> {
  return {
    /** 取字节：判据与句子在 `asset/upload.ts` 的 `assetBytesOf` 里 */
    "asset.get": ({ assetId }) => assetBytesOf(app, assetId),

    /** 交一份字节：上限那道门与端点那两件事在 `asset/upload.ts` 的 `uploadAsset` 里 */
    "asset.upload": async ({ base64, mime, name, sessionId }) => ({
      asset: await uploadAsset(app, { base64, mime, name, sessionId }),
    }),

    /**
     * 这一段用过的素材：会话不在（或者这一版根本没有那一段）就是空数组，不报错 —— 旧版这一条
     * 也是直接问库（`asset.ts:99` 的 `deps.assets.listBySession`），一段还没用图的新会话本来就
     * 该回空。
     */
    "asset.list": async ({ sessionId }) => app.assets.listBySession(sessionId),
  };
}
