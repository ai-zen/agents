/**
 * 素材域那两件事本身：交一份字节上来（`asset.upload`）与按 id 取一份字节（`asset.get`）。
 *
 * 为什么单独立一份：两个出口都要它 —— tRPC 那一颗（`asset/procedures.ts` 的 handler 只有一行）与
 * ACP 那一层（`session/prompt` 上的图块落成宿主的素材）。判据（上限、端点、哪一种「不在」）与句子都
 * 在这一份里，两个出口交回的是同一句话、同一个码。
 */
import type { App } from "../../app/App.js";
import { type ConfigEndpoint, endpointOf } from "../config/Config.js";
import { HostError } from "../../link/hostError.js";
import { resolveModel } from "../models/resolveModel.js";
import { base64ByteLength, MAX_ASSET_BYTES } from "./limits.js";
import type { AssetRow } from "./records.js";

/**
 * 交上来的一份字节。`name` 那两档与旧版一致（`string | null | undefined`）：粘贴进来的图没有文件名，
 * 客户端两种「没有」都交得上来。
 *
 * `sessionId` 是**可选**的一格（后加的，加法）：这一段会话的模型指着哪台端点，就用那一台
 * （`endpointOfSession` —— 判据与三个产出侧同一处）。不给就是此刻不知道端点 —— 与这一格长出来
 * 之前一模一样：不传、不记，出网那一刻才按收到它的那一段会话的模型查表（查不到就内联 base64）。
 */
export interface UploadAssetInput {
  readonly name?: string | null;
  readonly mime: string;
  readonly base64: string;
  readonly sessionId?: string;
}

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
export async function uploadAsset(app: App, input: UploadAssetInput): Promise<AssetRow> {
  const { base64, mime, name, sessionId } = input;
  const bytes = base64ByteLength(base64);
  if (bytes > MAX_ASSET_BYTES) {
    throw new HostError(
      "invalid-params",
      "asset-too-large",
      `一张最多 ${MAX_ASSET_BYTES} 字节（4MB），这一张 ${bytes} 字节。超出上限就报错，不截断`,
      { max: MAX_ASSET_BYTES, bytes },
    );
  }
  const endpoint = sessionId === undefined ? undefined : await endpointOfSession(app, sessionId);

  return await app.assets.put(Buffer.from(base64, "base64"), {
    mime,
    // 客户端给的两档「没有名字」都不带这一格：行上没有名字，不是名字叫 null
    ...(name === undefined || name === null ? {} : { name }),
    ...(endpoint === undefined ? {} : { endpoint }),
    // 端点声明了 `providerSessionHeader` 时上传那一趟要带这一段会话的标识（不带就回 400）
    ...(sessionId === undefined ? {} : { providerSessionId: sessionId }),
  });
}

/**
 * 按 id 取一份字节，连 `mime` 一起交回（`asset.get` 那一份出参）。
 *
 * 两处「不在」各自是一句结构化拒绝，不抛裸错：
 * - 行不在（id 谁都不认得）是 `not-found` / `asset-missing`；
 * - 行在而字节不在（库里那一行指着的摘要那一份没落盘 / 内存里也装不上）是
 *   `not-found` / `asset-bytes-missing` —— 它与上一种是两件事，客户端要说的话也不同。
 *
 * 字节读的是 `Assets.bytesOf`：正常路径上纯内存（唤醒时 `remember` 已经装好），兜底那一次才按内容
 * 寻址的通道同步取一次。这条通道只有 JSON：编一次码，与旧版 `getBytes(asset.id).toString("base64")`
 * 同一个口径。
 */
export function assetBytesOf(app: App, assetId: string): { mime: string; base64: string } {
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
  return { mime: row.mime, base64: Buffer.from(bytes).toString("base64") };
}
