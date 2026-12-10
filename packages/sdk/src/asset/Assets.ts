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

import { generateMessageId, type AgentNS } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { type AssetRow } from "./records.js";

export type AssetDeps = Pick<App, "store" | "blobs">;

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
   * 同一张图被 `view_image` 两次，历史里两次引用的是同一个 `assetId`。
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
      id: generateMessageId(),
      sha256,
      mime: options.mime,
      ...(options.name === undefined ? {} : { name: options.name }),
      size: bytes.byteLength,
      createdAt: Date.now(),
    };
    this.app.store.assets.put(row);
    // 字节按内容摘要落：同一份字节一份文件，行删了也不影响另一行指向它（去重之后不会有两行）
    this.app.blobs.put(sha256, bytes);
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
   * 只读内存：出网那一条路上不许有 IO。重启之后这张表是空的，上传那一笔（还没搬）会重新填；
   * 今天没有任何写入者，所以它恒为 `undefined`，方言因此一律走 base64。
   */
  fileIdOf(assetId: string, endpointId: string): string | undefined {
    return this.fileIds.get(assetId)?.get(endpointId);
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
