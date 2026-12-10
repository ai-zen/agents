/** 存储契约：八个问题组加一个事务口与一个关闭口，另加按内容寻址的字节通道。 */
import type { AgentNS } from "@ai-zen/agents-core";

import type { AssetRow } from "../asset/records.js";
import type { NoticeRow } from "../notice/records.js";
import type { SessionRow } from "../session/records.js";
import type { WorkspaceRow } from "../workspace/records.js";

/** 项目行那一组：一个目录只有一份 */
export interface WorkspacesStore {
  get(id: string): WorkspaceRow | undefined;
  /** 同一个 cwd 已经有了就是同一份，调用方先 byCwd 再建 */
  byCwd(cwd: string): WorkspaceRow | undefined;
  put(row: WorkspaceRow): void;
  /** 后建的排在前面 */
  list(): WorkspaceRow[];
  delete(id: string): void;
}

/** 会话行那一组 */
export interface SessionsStore {
  get(id: string): SessionRow | undefined;
  put(row: SessionRow): void;
  /** 全部项目的会话；置顶优先，再按 updatedAt 倒序 */
  list(): SessionRow[];
  /** 置顶优先，再按 updatedAt 倒序 */
  listByWorkspace(workspaceId: string): SessionRow[];
  delete(id: string): void;
}

/**
 * 一行消息：内核那条消息，加上投递那一次带进来的幂等键。
 * 键跟着这条消息一起活着：它在，同一个键重投就不该多出第二条。
 * 这里会出什么错：把键另存一处（一个不随消息删的索引、一张永不清理的表），消息删了而键留着，
 * 重投会拿到一个已经不存在的 messageId，客户端就此以为那一句还在。
 */
export interface MessageRow extends AgentNS.Message {
  readonly key?: string;
}

/**
 * 队列里的一条待取件：还没被取走的那一句话。
 * 它在这一行就是队列的账：取件那一刻这一行删掉，队列里不再有它。
 * `content` 是投递那一刻的原样正文：那行来源注释是落地成消息时才加的，这一行不存它。
 */
/**
 * 排队那一行的两格，从内核的投递形状派生：
 * - 优先级：急档能在两次请求之间被取走，缓档等手上这一批跑完；
 * - 来源：用户本人、另一段会话寄来的、宿主自己注入的。
 * 不在这里另写一份联合：内核加了第四个来源，这里跟着就有。
 */
export type InboxPriority = AgentNS.InboxEntryWithContent["priority"];
export type InboxSource = AgentNS.MessageSource;

export interface InboxEntry {
  /** 就是那条用户消息的 id：库里这一行的键，取件时按它删 */
  readonly id: string;
  readonly content: AgentNS.ContentBlock[];
  readonly createdAt: number;
  /** 急档还是缓档：重启之后按原档装回去，缓档不会因为重起一次就成了急档 */
  readonly priority: InboxPriority;
  readonly source?: InboxSource;
  /** 投递那一次带的幂等键。这一行活不过取件，所以认得这把键的不在这里 */
  readonly key?: string;
}

/** 消息那一组 */
export interface MessagesStore {
  /** 同一个 id 会反复写：流式那条边生成边落库，每次整条覆盖 */
  upsert(sessionId: string, message: MessageRow): void;
  get(id: string): MessageRow | undefined;
  /** after 那条认不出来时退回整段历史 */
  listBySession(sessionId: string, options?: { after?: string }): MessageRow[];
  /** 这一段会话里带着这把幂等键的那一条；没有就是 undefined */
  byKey(sessionId: string, key: string): MessageRow | undefined;
  /**
   * 从这一条开始往后的全删（含它自己），包括它之后的所有消息；交回删掉的条数。
   * 「往后」指的是这一段落库的次序，不是 `createdAt`：同一毫秒里落的两条只能靠次序分开。
   * 这一条不在这一段里就什么都不删，交回 0 —— 调用方不把「没有可删的」当成失败。
   * 这里会出什么错：只删这条，它之前的话还在、之后的话也还在；下一轮请求会把一段已经作废的
   * 对话接下去答，而库里那几行永远留着。
   */
  deleteFrom(sessionId: string, messageId: string): number;
  deleteBySession(sessionId: string): void;
}

/** 还没被取走的那几条话：进程重启之后它们还在等 */
export interface InboxStore {
  insert(sessionId: string, entry: InboxEntry): void;
  listBySession(sessionId: string): InboxEntry[];
  delete(id: string): void;
  /** 清掉这一段里排着的全部，交回条数：清完客户端要说「已清空 N 条」 */
  clear(sessionId: string): number;
}

/**
 * 通知行那一组。
 * 全局的那几条（没有 `sessionId`）与某一段的通知在同一张表里：`list` 全都给，`listBySession`
 * 只给那一段自己的 —— 全局通知不属于任何一段，按会话清的时候不该被连坐。
 */
export interface NoticesStore {
  put(row: NoticeRow): void;
  /** 全部，后落的排在前面 */
  list(): NoticeRow[];
  /** 这一段自己的那几条；全局的不在里面 */
  listBySession(sessionId: string): NoticeRow[];
  clear(): void;
  clearBySession(sessionId: string): void;
}

/**
 * 素材行那一组，另加两格「素材与端点的关联」。
 * 关联不另开一组：唯一键是 `(assetId, endpointId)`，它答的问题是「这份素材在这台端点上叫什么」，
 * 与素材行本身是同一件事的两面。
 * 这里会出什么错：把关联表做成素材行上的一格对象 —— 一台宿主连着几个端点时，每次写都会把别人
 * 刚记下的那一格覆盖掉。
 */
export interface AssetsStore {
  get(id: string): AssetRow | undefined;
  put(row: AssetRow): void;
  delete(id: string): void;
  list(): AssetRow[];
  /** 这一对已经有结论就换掉它，同一对只留一行 */
  putFile(assetId: string, endpointId: string, fileId: string): void;
  fileIdOf(assetId: string, endpointId: string): string | undefined;
}

/** 令牌行那一组。本域搬用时才填方法 */
export interface CredentialsStore {}

/** 搜索那一组。本域搬用时才填方法 */
export interface SearchStore {}

/**
 * 存储契约：八个问题组加一个事务口与一个关闭口。
 * 三个实现（内存 / sqlite / 文件）的物理形状各不相同，一个都不许漏到调用方。
 */
export interface Store {
  readonly workspaces: WorkspacesStore;
  readonly sessions: SessionsStore;
  readonly messages: MessagesStore;
  readonly inbox: InboxStore;
  readonly notices: NoticesStore;
  readonly assets: AssetsStore;
  readonly credentials: CredentialsStore;
  readonly search: SearchStore;
  batch<T>(work: () => T): T;
  close(): void;
}

/**
 * 按内容寻址的字节通道：一份字节一份文件，键由业务算（内容摘要），存储不猜。
 */
export interface Blobs {
  has(id: string): boolean;
  get(id: string): Uint8Array | undefined;
  put(id: string, bytes: Uint8Array): void;
  /**
   * 这一份字节落在磁盘上的哪个路径。
   * 这里会出什么错：内存实现答不出，恒为 undefined；「字节就在本地」那几处判据靠的正是这个差别。
   */
  pathOf(id: string): string | undefined;
  delete(id: string): void;
}
