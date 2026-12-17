/**
 * 素材域的那一条过程：客户端把一份字节交上来，交回拼消息时要的那一行。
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
 */
import { z } from "zod";

import { procedure, type HandlersOf } from "../link/Procedures.js";
import type { App } from "../app/App.js";
import { type ConfigEndpoint, endpointOf } from "../config/Config.js";
import { HostError } from "../link/hostError.js";
import { resolveModel } from "../models/resolveModel.js";
import { assetRowSchema } from "./records.js";

/**
 * 一张素材的上限：4MB（用户拍定的那一个数，`prd/09-attachments.md` 与账 7.1 同一个数）。
 *
 * 数值只在这里写一次：超出上限报错、不截断 —— 截断过的图片是另一张图，用户还会以为它完整地发出去了。
 * 旧版同一个数在 `modules/api/asset.ts:36`（`MAX_ASSET_BYTES`），粘贴那条路的 4MB 是它的客户端一半。
 */
export const MAX_ASSET_BYTES = 4 * 1024 * 1024;

/**
 * base64 字符串对应的字节数（不含空白），不解码。
 *
 * 它只在体积判据上用：这条通道上来的字节是 base64，量与落盘前先量一次，超限的那一份连解码都不必做。
 * 旧版同一个函数在 SDK 的 `shared/content-blocks.ts:74`（`base64ByteLength`），公式照搬。
 *
 * 导出是给 ACP 那一层用的（`acp/promptText.ts`）：一个带图的 `session/prompt` 在落域之前也要量一次，
 * 那一层不该再抄一份公式 —— 两处量出来的数不一样时，超限的图会先过了一层、到了这里才被拒。
 */
export function base64ByteLength(base64: string): number {
  const length = base64.replace(/\s/g, "").length;
  if (length === 0) return 0;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((length * 3) / 4) - padding);
}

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
   * `sessionId` 是**可选**的一格（后加的，加法）：这一段会话的模型指着哪台端点，就用那一台
   * （`endpointOfSession` —— 判据与三个产出侧同一处）。不给就是此刻不知道端点 —— 与这一格长出来
   * 之前一模一样：不传、不记，出网那一刻才按收到它的那一段会话的模型查表（查不到就内联 base64）。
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

/**
 * `asset.upload` 给的 `sessionId` → 这一段会话当前那台端点。
 *
 * **判据只有一处**（`config/Config.ts` 的 `endpointOf`）：与三个产出侧同一个 `model.endpointId` →
 * `config.endpoint()` 那条路。醒着的那一段直接读它手上那台模型（`agent.model`，与工具拿到的
 * `ctx.agent.model` 是同一格）；还没醒的那一段按行上的模型走一次三级解析（`resolveModel`，与唤醒
 * 同一处实现）。
 *
 * 认不出这一段（id 谁都不认得）、或者那一段此刻解析不出模型，都是 `undefined` —— 此刻不知道端点，
 * 不传、不记（出网内联）。**不抛**：上传只是省请求体的优化，解析失败不该让一次粘贴失败。
 */
async function endpointOfSession(
  app: App,
  sessionId: string,
): Promise<ConfigEndpoint | undefined> {
  const live = app.sessions.get(sessionId);
  if (live !== undefined) {
    const session = await app.sessions.liveIfAssembled(sessionId, live);
    return endpointOf(app.config, session?.agent.model.endpointId);
  }
  const row = app.sessions.row(sessionId);
  if (row === undefined) return undefined;
  try {
    const resolved = resolveModel(app, {
      sessionModelId: row.modelId,
      sessionThinkingLevel: row.thinkingLevel,
      agentId: row.agentId,
      // 第三级（`defaultModel`）按这一段所属那个项目那一层合成（`TRD.md` §18）
      settings: app.settings.scoped({ workspaceId: row.workspaceId }),
    });
    return endpointOf(app.config, resolved.model.endpointId);
  } catch {
    return undefined;
  }
}

export function assetHandlers(app: App): HandlersOf<typeof assetProcedures> {
  return {
    /**
     * 取字节。两处「不在」各自是一句结构化拒绝，不抛裸错：
     * - 行不在（id 谁都不认得）是 `not-found` / `asset-missing`；
     * - 行在而字节不在（库里那一行指着的摘要那一份没落盘 / 内存里也装不上）是
     *   `not-found` / `asset-bytes-missing` —— 它与上一种是两件事，客户端要说的话也不同。
     *
     * 字节读的是 `Assets.bytesOf`：正常路径上纯内存（唤醒时 `remember` 已经装好），兜底那一次
     * 才按内容寻址的通道同步取一次。
     */
    "asset.get": ({ assetId }) => {
      const row = app.assets.get(assetId);
      if (row === undefined) {
        throw new HostError(
          "not-found",
          "asset-missing",
          `读不出素材「${assetId}」：库上没有这一行`,
          { entity: "asset", assetId },
        );
      }
      const bytes = app.assets.bytesOf(assetId);
      if (bytes === undefined) {
        throw new HostError(
          "not-found",
          "asset-bytes-missing",
          `读不出素材「${assetId}」：那一行在，字节不在`,
          { entity: "asset", assetId, sha256: row.sha256 },
        );
      }
      // 这条通道只有 JSON：编一次码，与旧版 `getBytes(asset.id).toString("base64")` 同一个口径
      return { mime: row.mime, base64: Buffer.from(bytes).toString("base64") };
    },

    /**
     * 超限与落域两件事都在这里，顺序就是旧版那一份：先按 base64 量体积、超了报错（什么都不落），
     * 再把字节交给素材域（摘要做 id、同一份字节只有一行、字节进字节通道、宽高现量）。
     *
     * **当前端点从 `sessionId` 那一格来**（`prd/09-attachments.md`：「能复用就复用、换端点就内联、
     * 都不行才上传一次」）—— 仓主 2026-12-15 定的：粘上来的图也要能在落地那一步就传一次，否则那
     * 一半需求只做了一半。给了 `sessionId` 就按那一段的模型解出端点；**不给就是此刻不知道端点**
     * （不猜一台：拿配置里的默认模型顶上会把一份字节传到一段不相干的会话那台端点上去），行为与
     * 这一格长出来之前一模一样 —— 不传、不记，出网内联。
     *
     * 拒绝是 `invalid-params` / `asset-too-large`，句子里带两个数：这一张多少字节、上限多少字节。
     * 这两个数也从 `details` 出去 —— 客户端要据此写「这一张 6.1MB，最多 4MB」这类话，而不是从
     * 一句成品句子里再拆一遍。
     */
    "asset.upload": async ({ base64, mime, name, sessionId }) => {
      const bytes = base64ByteLength(base64);
      if (bytes > MAX_ASSET_BYTES) {
        throw new HostError(
          "invalid-params",
          "asset-too-large",
          `一张最多 ${MAX_ASSET_BYTES} 字节（4MB），这一张 ${bytes} 字节。` +
            `超出上限就报错，不截断`,
          { max: MAX_ASSET_BYTES, bytes },
        );
      }
      const endpoint =
        sessionId === undefined ? undefined : await endpointOfSession(app, sessionId);

      return {
        asset: await app.assets.put(Buffer.from(base64, "base64"), {
          mime,
          // 客户端给的两档「没有名字」都不带这一格：行上没有名字，不是名字叫 null
          ...(name === undefined || name === null ? {} : { name }),
          ...(endpoint === undefined ? {} : { endpoint }),
          // 端点声明了 `providerSessionHeader` 时上传那一趟要带这一段会话的标识（不带就回 400）
          ...(sessionId === undefined ? {} : { providerSessionId: sessionId }),
        }),
      };
    },

    /**
     * 这一段用过的素材：会话不在（或者这一版根本没有那一段）就是空数组，不报错 —— 旧版这一条
     * 也是直接问库（`asset.ts:99` 的 `deps.assets.listBySession`），一段还没用图的新会话本来就
     * 该回空。
     */
    "asset.list": async ({ sessionId }) => app.assets.listBySession(sessionId),
  };
}
