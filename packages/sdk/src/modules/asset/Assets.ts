/**
 * 素材域：一份字节一行，内容相同的只留一行；字节落在按内容寻址的通道上，摘要就是它的键。
 *
 * 两份内存状态是这一域的重点：字节按 `assetId`，`fileId` 按 `(assetId, endpointId)`。两份都在内存里
 * 是因为出网那一条路上（方言拼请求体、`asset/transport.ts` 查表）一次 IO 都没有（`TRD.md §7`）。
 * 两份状态的写入口也是两处，就是 `§7` 那两句：
 *
 * - **产出侧**（{@link Assets.put}）：产生 `assetId` 的那一刻，字节就在手上，调用方也知道当前是哪台
 *   端点 —— 端点认 Files API（`endpoint.capabilities.filesApi`）就当场传一次，拿到 `fileId` 写两处
 *   （内存这张表 + 库里那两格 `store.assets.putFile`）。没传成、端点不认、或者此刻不知道端点，那两处
 *   都不写，素材照样可用（出网退回内联 base64）。
 * - **唤醒**（{@link Assets.remember}）：把历史里引用到的素材载进内存 —— 字节，以及库里已经写下的
 *   那个结论（只问这一段会话此刻那台端点，一次查询）。**不补传**：查不到就是不载，那一趟出网内联
 *   base64。
 *
 * 出网那一刻只查表（`fileIdOf`）：查到就发 `{ type: "file", file_id }`，查不到就拼 base64。
 * 这里会出什么错：把字节只放在盘上、让方言去读，那么每一轮请求都要为同一张图读一次盘；
 * 或者按 `assetId` 存字节、却按摘要去查，两张内容相同的图会互相看不见；或者把上传挪到出网那一刻，
 * 那一趟就成了 IO 与网络请求，同一段历史重发两次的请求体也不再逐字节相同。
 */
import { createHash } from "node:crypto";

import { type AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { ConfigEndpoint } from "../config/Config.js";
import { blocksOf } from "../session/updates.js";
import { uploadFile } from "./filesApi.js";
import { probeImageSize } from "./probe.js";
import { type AssetRow } from "./records.js";

export type AssetDeps = Pick<App, "store" | "blobs" | "sessions" | "clock" | "ids" | "log" | "fetch">;

/**
 * 存一份字节时要一起给出的那几格。
 *
 * `endpoint` 是**当前端点**（产出这一刻手上那一台）：`undefined` 就是此刻不知道端点 —— 不传、不记，
 * 出网内联。不是「先猜一台」（猜错的那一趟会把一份字节传到一个不存在的 `/files` 上）。
 * `providerSessionId` 是这一段在服务方那一侧的标识：端点声明了 `providerSessionHeader` 时上传那一趟
 * 要带它，不带就回 400（见 `asset/filesApi.ts`）。
 */
export interface NewAsset {
  readonly mime: string;
  readonly name?: string;
  /** 当前端点；不给就是此刻不知道端点 */
  readonly endpoint?: ConfigEndpoint;
  /** 这一段会话的标识（与模型那一侧拼头用的是同一串）；没有会话的那几条路不给 */
  readonly providerSessionId?: string;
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
   *
   * ## 上传就在这一步（`TRD.md §7` 那张表的产出侧写入口）
   *
   * 四件事一次做完：
   *
   * 1. 字节落 `blobs`、行落库（上面那几句）；
   * 2. **当前端点认 Files API**（`endpoint.capabilities.filesApi`）就立刻把这份字节传一次 —— 字节此刻
   *    就在手上，不必再从盘上读；
   * 3. 拿到 `fileId` 就写两处：内存这张 `fileIds` 表与库里 `store.assets.putFile`；
   * 4. 没传成、端点不认、或者**此刻不知道端点**（`endpoint` 没给）：那两处都不写，**不影响素材本身**
   *    —— 行照旧在、字节照旧可用，出网退回内联 base64（支持 Files API 的端点同样收 base64）。
   *    没传成的那一趟记一行日志（哪一份、哪台端点、为什么）。
   *
   * 「同一对已有结论就跳过」：`fileIdOf(row.id, endpoint.id)` 有值就不再传 —— 同一张图第二次交给同一台
   * 端点，表里已经有那一行。`put` 返回旧行的这一支也不例外（同一份字节被两条路径先后交上来）：字节
   * 刚被装回内存，上传那一格照旧看表。
   */
  async put(bytes: Uint8Array, options: NewAsset): Promise<AssetRow> {
    const row = this.storeBytes(bytes, options);
    await this.uploadOne(row, bytes, options);
    return row;
  }

  /** `put` 的第 1 件事：字节与行落定（同步，交回那一行） */
  private storeBytes(bytes: Uint8Array, options: NewAsset): AssetRow {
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

  /**
   * `put` 的第 2~4 步：这一份字节在当前那一台端点上还没有结论、而那一台认 Files API 时传一次。
   *
   * 不抛：这里是「省一次请求体」的优化，不是素材落地的前提 —— 没传成只记一行，素材照旧可用。
   * 不重试：失败就是失败，下一份字节（或者下一次重新产出）再看运气，不在这里把一张图重发三次。
   */
  private async uploadOne(row: AssetRow, bytes: Uint8Array, options: NewAsset): Promise<void> {
    const endpoint = options.endpoint;
    // 此刻不知道端点（`undefined`）= 不传、不记，出网内联；端点不认 Files API 同理
    if (endpoint === undefined || !endpoint.capabilities.filesApi) return;
    // 同一对已有结论就跳过
    if (this.fileIdOf(row.id, endpoint.id) !== undefined) return;
    const outcome = await uploadFile(
      endpoint,
      {
        bytes,
        mime: row.mime,
        // 没有文件名时给一个：这一格是给人看的，缺了不该让整趟上传失败
        name: row.name ?? `${row.id}.bin`,
      },
      {
        fetch: this.app.fetch,
        ...(options.providerSessionId === undefined
          ? {}
          : { providerSessionId: options.providerSessionId }),
      },
    );
    if (!outcome.ok) {
      this.app.log.warn(
        `Cannot upload asset "${row.id}" to "${endpoint.baseUrl}/files": ${outcome.message}`,
      );
      return;
    }
    this.putFileId(row.id, endpoint.id, outcome.fileId);
  }

  /** 记下「这一份素材在这台端点上叫什么」：内存与库一起写（只写库里的，出网那一条路上看不到） */
  private putFileId(assetId: string, endpointId: string, fileId: string): void {
    const byEndpoint = this.fileIds.get(assetId);
    if (byEndpoint === undefined) this.fileIds.set(assetId, new Map([[endpointId, fileId]]));
    else byEndpoint.set(endpointId, fileId);
    this.app.store.assets.putFile(assetId, endpointId, fileId);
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
    for (const message of this.app.store.sessionMessages.listBySession(sessionId)) {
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
   * 把一份素材装进内存：唤醒时按历史里引用到的 id 逐个调一次（`Session.restoreHistory`）。
   * 磁盘上也没有的那一份就装不上，不报错 —— 那一条消息下一次出网时会自己说清字节不在。
   *
   * **顺带把已有结论载进内存**（`TRD.md §7`「写入口两处」的唤醒那一处）：库里那两个（`store.assets.putFile`）
   * 是上一次跑的时候写下的，重启之后内存这张 `fileIds` 表是空的，而零 IO 的出网路上只读内存。
   * 这里**只载已有结论、不补传**（`§7`「不补传」按这个意思守）：查不到就是没结论，那一趟出网内联
   * base64。
   *
   * `endpointId` 是这一段会话此刻那台端点（`Session.restoreHistory` 交的是 `agent.model.endpointId`）：
   * 结论的键是 `(assetId, endpointId)` 两格，**只问这一台**（一次查询就够）—— 按配置里所有端点逐个
   * 问是 N 次读盘，而这件事本来只有一台端点关心。不给就是不知道端点，字节照装、结论不载。
   */
  remember(assetId: string, endpointId?: string): void {
    const row = this.get(assetId);
    if (row === undefined) return;
    if (!this.bytes.has(assetId)) {
      const stored = this.app.blobs.get(row.sha256);
      if (stored !== undefined) this.bytes.set(assetId, stored);
    }
    if (endpointId === undefined) return;
    if (this.fileIdOf(assetId, endpointId) !== undefined) return;
    const fileId = this.app.store.assets.fileIdOf(assetId, endpointId);
    if (fileId === undefined) return;
    const byEndpoint = this.fileIds.get(assetId);
    if (byEndpoint === undefined) this.fileIds.set(assetId, new Map([[endpointId, fileId]]));
    else byEndpoint.set(endpointId, fileId);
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
   *
   * **只读内存：出网那一条路上不许有 IO**（`TRD.md §7`：这两份状态都在素材域的内存里）。去问库
   * （`store.assets.fileIdOf`）是一次同步读盘，而那些 IO 就是那一句要防的东西 —— 所以库里那一格
   * 由产出（`put` → `putFileId`）与唤醒（`remember`，只载已有结论）载进内存，出网这一拍就只剩
   * 这一张表。查到 = 发 `{ type: "file", file_id }`；查不到 = 这一趟走内联 base64。
   * 这里会出什么错：调用方拿 `undefined` 当「这一份发不出去」—— 不是，它是「这一趟走内联」。
   */
  fileIdOf(assetId: string, endpointId: string): string | undefined {
    return this.fileIds.get(assetId)?.get(endpointId);
  }

  /**
   * 把一份素材整个删掉：行、字节、两处内存。只由「引用归零」那一处调 —— 同一张图可能还被另一段
   * 会话的历史指着，那时删了它，那一段下一次唤醒就发不出那张图。
   *
   * 库里那两格（`putFile` / `fileIdOf`）不在这里清：它们跟着 `assets` 那一行走，删行时一起没。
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
