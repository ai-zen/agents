/**
 * 素材域：一份字节一行，内容相同的只留一行；字节落在按内容寻址的通道上，摘要就是它的键。
 *
 * 两处内存状态是这一域的重点：字节按 `assetId`，`fileId` 按 `(assetId, endpointId)`。
 * 出网那一条路上（方言拼请求体）因此一次 IO 都没有 —— 那是唤醒时 `remember` 与本域写入口
 * 一起铺好的。
 * 这里会出什么错：把字节只放在盘上、让方言去读，那么每一轮请求都要为同一张图读一次盘；
 * 或者按 `assetId` 存字节、却按摘要去查，两张内容相同的图会互相看不见。
 */
import { createHash } from "node:crypto";

import { type AgentNS } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { blocksOf } from "../session/updates.js";
import type { ConfigEndpoint } from "../config/Config.js";
import { uploadFile } from "./filesApi.js";
import { probeImageSize } from "./probe.js";
import { type AssetRow } from "./records.js";

export type AssetDeps = Pick<
  App,
  "store" | "blobs" | "sessions" | "clock" | "ids" | "log" | "fetch"
>;

/** 存一份字节时要一起给出的那两格；`name` 是可选的，贴进来的图常常没有文件名 */
export interface NewAsset {
  readonly mime: string;
  readonly name?: string;
}

/**
 * 素材域。
 *
 * 上界与淘汰这一笔不做：一律不淘汰。`TRD §15` 把它列为待定项（「素材什么时候真被删」的
 * 体积上限一面），`TODO` 里挂的是「等用户拍板」。今天只有一条删除路径：引用归零
 * （`forget`，由删会话那一处调）。
 */
export class Assets {
  private readonly bytes = new Map<string, Uint8Array>();
  private readonly fileIds = new Map<string, Map<string, string>>();

  constructor(private readonly app: AssetDeps) {}

  /**
   * 存一份字节，交回它那一行。内容摘要已经有一行时交回原来那一行，不新建 ——
   * 同一张图被 `view_image` 两次、被客户端交上来两次，历史里那几处引用的是同一个 `assetId`。
   *
   * 宽高在这里量一次（只读文件头，见 `probe.ts`）：量不到就是空，不重试、不告警 —— 它只给界面
   * 排版用，为一张认不出格式的文件报一次警毫无用处。**认不出不是拒收**：`mime` 是交字节那一方
   * 说的话，这里原样收下（旧版 `AssetService.store` 同一个口径）。
   *
   * 落域的次序：先写字节、再写行。反过来的话，崩在中间会留下一条「行在、字节没了」的素材 ——
   * 它会一直出现在列表里，而每一次出网都只能换成一句「这一份发不出去」。
   */
  put(bytes: Uint8Array, options: NewAsset): AssetRow {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const known = this.rows().find((row) => row.sha256 === sha256);
    if (known !== undefined) {
      // 重启之后缓存是空的：这一份字节刚刚才在手上，顺手装上
      this.bytes.set(known.id, bytes);
      return known;
    }

    const row: AssetRow = {
      id: this.app.ids.next(),
      sha256,
      mime: options.mime,
      ...(options.name === undefined ? {} : { name: options.name }),
      size: bytes.byteLength,
      createdAt: this.app.clock.now(),
      // 解不出时 `probeImageSize` 是 `undefined`，摊开就什么都不加（这两格是可选的）
      ...probeImageSize(bytes),
    };
    // 字节按内容摘要落：同一份字节一份文件，行删了也不影响另一行指向它（去重之后不会有两行）
    this.app.blobs.put(sha256, bytes);
    this.app.store.assets.put(row);
    this.bytes.set(row.id, bytes);
    return row;
  }

  get(id: string): AssetRow | undefined {
    return this.app.store.assets.get(id);
  }

  rows(): AssetRow[] {
    return this.app.store.assets.list();
  }

  /**
   * 这一段会话用过的素材行，按落下的先后（`createdAt`，同一毫秒再按 id）。
   *
   * 「用过」的判据与 `Sessions.cost` 数的那一份是同一个 —— 那一段的消息正文里的图片块：库上那几行
   * 算一份，活物身上那一份也算一份（图片块通常落在一条工具结果上，而工具结果不入账，只看库的话
   * 「这一段用过哪些素材」永远少几张）。两处各写一遍这个判据迟早不一致，但会话域那一处是私有的
   * （`Sessions.referencedAssets`），这一版只能在这里按同一口径再算一次。
   *
   * 不在库里的 id（素材已经被引用归零删掉、历史里那一格还指着它）跳过：交不出一行的东西不进清单。
   * 装不起来的那一段与「没有活物」同一份清单（`liveIfAssembled` 接住那一下，交回 `undefined`）：
   * 它此刻没有记忆可读，库里那一份照样数得到。不接住的话，一张素材清单会因一次与它无关的装配
   * 失败整个报错 —— 客户端看到的是一段「图丢了」的会话。
   * 原因不在这一处说（与 `Sessions.cost` 同一口径）：这是一次读一眼，那一段装配的错已由叫醒它
   * 的那一条报过。
   */
  async listBySession(sessionId: string): Promise<AssetRow[]> {
    const ids = new Set<string>();
    for (const message of this.app.store.messages.listBySession(sessionId)) {
      for (const assetId of assetIdsOf(blocksOf(message.content))) ids.add(assetId);
    }
    const live = this.app.sessions.get(sessionId);
    const session =
      live === undefined ? undefined : await this.app.sessions.liveIfAssembled(sessionId, live);
    if (session !== undefined) {
      for (const message of session.agent.messages) {
        for (const assetId of assetIdsOf(blocksOf(message.content))) ids.add(assetId);
      }
    }

    const rows: AssetRow[] = [];
    for (const id of ids) {
      const row = this.get(id);
      if (row !== undefined) rows.push(row);
    }
    return rows.sort((left, right) =>
      left.createdAt === right.createdAt
        ? left.id.localeCompare(right.id)
        : left.createdAt - right.createdAt,
    );
  }

  /**
   * 把一份素材的字节装进内存：唤醒时按历史里引用到的 id 逐个调一次。
   * 磁盘上也没有的那一份就装不上，不报错 —— 那一条消息下一次出网时会自己说清字节不在。
   */
  remember(assetId: string): void {
    if (this.bytes.has(assetId)) return;
    const row = this.get(assetId);
    if (row === undefined) return;
    const stored = this.app.blobs.get(row.sha256);
    if (stored !== undefined) this.bytes.set(assetId, stored);
  }

  /**
   * 这一份素材的字节；内存里没有就去按内容寻址的通道取一次（同步），取不到给 `undefined`。
   * 正常路径上这里是纯内存：唤醒时 `remember` 已经把这一段用到的素材装进来了，兜底的那一次
   * 只发生在「刚起的进程、还没唤醒过」这种时候。
   */
  bytesOf(assetId: string): Uint8Array | undefined {
    const cached = this.bytes.get(assetId);
    if (cached !== undefined) return cached;
    this.remember(assetId);
    return this.bytes.get(assetId);
  }

  /**
   * 这一份素材在这一台端点上已经有 `fileId` 了没有。
   * 只读内存：出网那一条路上不许有 IO。重启之后这张表是空的，`uploadMissing` 会在下一次唤醒
   * 重新填；没有那一格时方言一律走 base64（`ChatCompletionsModel.wireImage`）。
   */
  fileIdOf(assetId: string, endpointId: string): string | undefined {
    return this.fileIds.get(assetId)?.get(endpointId);
  }

  /**
   * 把这几份素材传到这一台端点上去，换回各自的 `file_id`（端点认 Files API 时才有人调这里）。
   *
   * 三件都不做：已有的不重传（`fileIdOf` 说过有就算了）、字节不在的跳过、出错只记一行。理由同一个
   * —— 这一支是省流量的优化，不是必经之路：拿不到 `file_id` 的那一份退回 base64 仍然发得出去。
   * 因此这里不抛、不重试：下一次唤醒还会走到这里，网络好的那一次自然就成了。
   *
   * `providerSessionId` 由调用方（`Sessions.bootstrap`）给：端点声明了会话头时上传那一趟要带它，
   * 不带就回 400（见 `uploadFile`）。
   */
  async uploadMissing(
    assetIds: readonly string[],
    endpoint: ConfigEndpoint,
    providerSessionId?: string,
  ): Promise<void> {
    for (const assetId of assetIds) {
      if (this.fileIdOf(assetId, endpoint.id) !== undefined) continue;
      const row = this.get(assetId);
      const bytes = this.bytesOf(assetId);
      if (row === undefined || bytes === undefined) continue;
      try {
        const fileId = await uploadFile(
          endpoint,
          {
            bytes,
            mime: row.mime,
            // 没有文件名时给一个：这一格是给人看的，缺了不该让整趟上传失败
            name: row.name ?? `${assetId}.bin`,
          },
          {
            fetch: this.app.fetch,
            ...(providerSessionId === undefined ? {} : { providerSessionId }),
          },
        );
        this.putFileId(assetId, endpoint.id, fileId);
      } catch (cause) {
        this.app.log.warn(
          `Cannot upload asset "${assetId}" to "${endpoint.baseUrl}": ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }
  }

  /** 记下「这一份素材在这台端点上叫什么」：内存与库一起写，重启之后那一格还在 */
  putFileId(assetId: string, endpointId: string, fileId: string): void {
    const byEndpoint = this.fileIds.get(assetId);
    if (byEndpoint === undefined) this.fileIds.set(assetId, new Map([[endpointId, fileId]]));
    else byEndpoint.set(endpointId, fileId);
    this.app.store.assets.putFile(assetId, endpointId, fileId);
  }

  /**
   * 把一份素材整个删掉：行、字节、两处内存。只由「引用归零」那一处调 —— 同一张图可能还被另一段
   * 会话的历史指着，那时删了它，那一段下一次唤醒就发不出那张图。
   */
  forget(assetId: string): void {
    const row = this.get(assetId);
    this.fileIds.delete(assetId);
    this.bytes.delete(assetId);
    this.app.store.assets.delete(assetId);
    if (row !== undefined) this.app.blobs.delete(row.sha256);
  }
}

/** 一段内容里引用到的素材 id（去重，按出现的先后）。写历史与扫引用走的是同一份判据 */
export function assetIdsOf(content: readonly AgentNS.ContentBlock[]): string[] {
  const ids = new Set<string>();
  for (const block of content) {
    if (block.type === "image") ids.add(block.assetId);
  }
  return [...ids];
}
