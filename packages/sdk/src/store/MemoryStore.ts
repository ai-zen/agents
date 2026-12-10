/** 存储契约的内存实现：八组都用 Map 撑着，进程一重启全部消失。 */
import type { AssetRow } from "../asset/records.js";
import type { NoticeRow } from "../notice/records.js";
import type { SessionRow } from "../session/records.js";
import type {
  AssetsStore,
  CredentialsStore,
  InboxEntry,
  InboxStore,
  MessageRow,
  MessagesStore,
  NoticesStore,
  SearchStore,
  SessionsStore,
  Store,
  WorkspacesStore,
} from "./Store.js";
import type { WorkspaceRow } from "../workspace/records.js";

/** 一条消息在内存里的落脚处：它属于哪段会话，以及那一整条载荷。 */
interface MessageSlot {
  sessionId: string;
  message: MessageRow;
}

/** 一条待取件在内存里的落脚处：它的 id 与那一整条载荷。 */
interface InboxSlot {
  id: string;
  entry: InboxEntry;
}

/**
 * 会话行的次序：置顶优先、updatedAt 倒序；updatedAt 撞在同一毫秒时用 createdAt 兜底，
 * 否则同一批建出来的两段会话每次列出来的先后都可能不一样。
 */
function byPinnedThenUpdated(a: SessionRow, b: SessionRow): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return b.createdAt - a.createdAt;
}

/**
 * 通知行的次序：后落的在前，同一毫秒按 id 定序。
 * 这里会出什么错：只按 `createdAt` 排，同一次里连写的两条通知每次列出来的先后都可能不一样。
 */
function byNewestThenId(a: NoticeRow, b: NoticeRow): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 内存实现：重启即丢，库里那一份账在进程退出时一并消失。
 * 这里会出什么错：有人拿它跑真实使用，重启之后会话与消息一条都不剩。
 */
export class MemoryStore implements Store {
  private readonly workspaceRows = new Map<string, WorkspaceRow>();
  private readonly sessionRows = new Map<string, SessionRow>();
  private readonly messageRows = new Map<string, MessageSlot>();
  /** 每段会话里消息 id 的插入顺序：listBySession 的次序就是这一份 */
  private readonly messageSeq = new Map<string, string[]>();
  private readonly inboxRows = new Map<string, InboxSlot[]>();
  private readonly assetRows = new Map<string, AssetRow>();
  private readonly noticeRows = new Map<string, NoticeRow>();
  /** (assetId, endpointId) → fileId：内存里没存源那段索引，两张 Map 就够了 */
  private readonly assetFiles = new Map<string, Map<string, string>>();

  readonly workspaces: WorkspacesStore = {
    get: (id) => this.workspaceRows.get(id),
    byCwd: (cwd) => {
      for (const row of this.workspaceRows.values()) {
        if (row.cwd === cwd) return row;
      }
      return undefined;
    },
    put: (row) => {
      for (const existing of this.workspaceRows.values()) {
        if (existing.id !== row.id && existing.cwd === row.cwd) {
          throw new Error(`这个目录已经有一行项目了：${row.cwd}`);
        }
      }
      this.workspaceRows.set(row.id, row);
    },
    // 后建的排在前面；同一毫秒建的两行按 id 定序 —— 不兜这一手，同一批建出来的行每次列出来
    // 的先后都可能不一样
    list: () =>
      [...this.workspaceRows.values()].sort(
        (a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      ),
    delete: (id) => {
      this.workspaceRows.delete(id);
    },
  };

  readonly sessions: SessionsStore = {
    get: (id) => this.sessionRows.get(id),
    put: (row) => {
      this.sessionRows.set(row.id, row);
    },
    // 置顶优先、updatedAt 倒序，与列表的次序同一份判据
    list: () => [...this.sessionRows.values()].sort(byPinnedThenUpdated),
    listByWorkspace: (workspaceId) =>
      [...this.sessionRows.values()]
        .filter((row) => row.workspaceId === workspaceId)
        .sort(byPinnedThenUpdated),
    delete: (id) => {
      this.sessionRows.delete(id);
    },
  };

  readonly messages: MessagesStore = {
    upsert: (sessionId, message) => {
      const known = this.messageRows.has(message.id);
      this.messageRows.set(message.id, { sessionId, message });
      // 同一条 id 反复写只换载荷，不动它在会话里的位置
      if (known) return;
      const seq = this.messageSeq.get(sessionId);
      if (seq === undefined) {
        this.messageSeq.set(sessionId, [message.id]);
        return;
      }
      seq.push(message.id);
    },
    get: (id) => this.messageRows.get(id)?.message,
    listBySession: (sessionId, options) => {
      const seq = this.messageSeq.get(sessionId);
      if (seq === undefined) return [];
      const after = options?.after;
      const at = after === undefined ? -1 : seq.indexOf(after);
      const ids = at < 0 ? seq : seq.slice(at + 1);
      const out: MessageRow[] = [];
      for (const id of ids) {
        const slot = this.messageRows.get(id);
        if (slot !== undefined) out.push(slot.message);
      }
      return out;
    },
    byKey: (sessionId, key) => {
      const seq = this.messageSeq.get(sessionId);
      if (seq === undefined) return undefined;
      for (const id of seq) {
        const message = this.messageRows.get(id)?.message;
        if (message?.key === key) return message;
      }
      return undefined;
    },
    deleteFrom: (sessionId, messageId) => {
      const seq = this.messageSeq.get(sessionId);
      if (seq === undefined) return 0;
      const at = seq.indexOf(messageId);
      if (at < 0) return 0;
      const removed = seq.length - at;
      for (const id of seq.slice(at)) this.messageRows.delete(id);
      seq.length = at;
      return removed;
    },
    deleteBySession: (sessionId) => {
      const seq = this.messageSeq.get(sessionId);
      if (seq === undefined) return;
      for (const id of seq) this.messageRows.delete(id);
      this.messageSeq.delete(sessionId);
    },
  };

  readonly inbox: InboxStore = {
    insert: (sessionId, entry) => {
      const list = this.inboxRows.get(sessionId);
      if (list === undefined) {
        this.inboxRows.set(sessionId, [{ id: entry.id, entry }]);
        return;
      }
      list.push({ id: entry.id, entry });
    },
    listBySession: (sessionId) => {
      const list = this.inboxRows.get(sessionId);
      if (list === undefined) return [];
      return list.map((slot) => slot.entry);
    },
    delete: (id) => {
      for (const [sessionId, list] of this.inboxRows) {
        const at = list.findIndex((slot) => slot.id === id);
        if (at < 0) continue;
        list.splice(at, 1);
        if (list.length === 0) this.inboxRows.delete(sessionId);
        return;
      }
    },
    clear: (sessionId) => {
      const cleared = this.inboxRows.get(sessionId)?.length ?? 0;
      this.inboxRows.delete(sessionId);
      return cleared;
    },
  };

  // 两组的方法还没定，各自先是一个空对象
  readonly notices: NoticesStore = {
    put: (row) => {
      this.noticeRows.set(row.id, row);
    },
    // 后落的排在前面；同一毫秒落的两行按 id 定序，否则两张先后来到同一毫秒的通知次序会飘
    list: () => [...this.noticeRows.values()].sort(byNewestThenId),
    listBySession: (sessionId) =>
      [...this.noticeRows.values()]
        .filter((row) => row.sessionId === sessionId)
        .sort(byNewestThenId),
    clear: () => {
      this.noticeRows.clear();
    },
    clearBySession: (sessionId) => {
      for (const [id, row] of this.noticeRows) {
        if (row.sessionId === sessionId) this.noticeRows.delete(id);
      }
    },
  };
  readonly credentials: CredentialsStore = {};
  readonly search: SearchStore = {};

  readonly assets: AssetsStore = {
    get: (id) => this.assetRows.get(id),
    put: (row) => {
      this.assetRows.set(row.id, row);
    },
    delete: (id) => {
      // 行没了，关联也跟着没了：否则那一对会成为指不到素材的孤儿
      this.assetFiles.delete(id);
      this.assetRows.delete(id);
    },
    // 后落的排在前面：一份刚落下的素材在列表里先看得见
    list: () => [...this.assetRows.values()].sort((a, b) => b.createdAt - a.createdAt),
    putFile: (assetId, endpointId, fileId) => {
      const byEndpoint = this.assetFiles.get(assetId);
      if (byEndpoint === undefined) this.assetFiles.set(assetId, new Map([[endpointId, fileId]]));
      else byEndpoint.set(endpointId, fileId);
    },
    fileIdOf: (assetId, endpointId) => this.assetFiles.get(assetId)?.get(endpointId),
  };

  /** 内存实现没有事务可言：work 跑完就算，中途抛错也没有东西要回滚 */
  batch<T>(work: () => T): T {
    return work();
  }

  close(): void {
    this.workspaceRows.clear();
    this.sessionRows.clear();
    this.messageRows.clear();
    this.messageSeq.clear();
    this.inboxRows.clear();
    this.assetRows.clear();
    this.noticeRows.clear();
    this.assetFiles.clear();
  }
}
