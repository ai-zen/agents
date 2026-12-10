/** 存储契约：八个问题组加一个事务口与一个关闭口，另加按内容寻址的字节通道。 */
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
  /** 置顶优先，再按 updatedAt 倒序 */
  listByWorkspace(workspaceId: string): SessionRow[];
  delete(id: string): void;
}

/** 消息那一组。载荷是内核对外的消息形状，内核还没搬，先一律 unknown */
export interface MessagesStore {
  /** 同一个 id 会反复写：流式那条边生成边落库，每次整条覆盖 */
  upsert(sessionId: string, message: unknown): void;
  get(id: string): unknown;
  /** after 那条认不出来时退回整段历史 */
  listBySession(sessionId: string, options?: { after?: string }): unknown[];
  deleteBySession(sessionId: string): void;
}

/** 还没被取走的那几条话：进程重启之后它们还在等 */
export interface InboxStore {
  insert(sessionId: string, entry: unknown): void;
  listBySession(sessionId: string): unknown[];
  delete(id: string): void;
  clear(sessionId: string): void;
}

/** 通知行那一组。本域搬用时才填方法 */
export interface NoticesStore {}

/** 素材行那一组。本域搬用时才填方法 */
export interface AssetsStore {}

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
