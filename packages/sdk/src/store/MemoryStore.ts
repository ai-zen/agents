/** 存储契约的内存实现：八组都用 Map 撑着，进程一重启全部消失。 */
import type { AssetRow } from "../modules/asset/records.js";
import type { CredentialRow } from "../modules/credential/records.js";
import type { NoticeRow } from "../modules/notice/records.js";
import { messageTextMatches, searchTextOf, sessionNameMatches, snippetOf } from "../modules/search/text.js";
import type { SearchHit } from "../modules/search/records.js";
import type { EndpointRow, ImageModelRow, ModelRow } from "../modules/models/records.js";
import type { SessionRow } from "../modules/session/records.js";
import type { SessionTools } from "../modules/session/tools.js";
import type {
  AssetsStore,
  CredentialsStore,
  EndpointsStore,
  ImageModelsStore,
  ModelsStore,
  InboxEntry,
  SessionInboxStore,
  MessageRow,
  SessionMessagesStore,
  NoticesStore,
  SearchStore,
  SessionToolsStore,
  SessionsStore,
  Store,
  WorkspacesStore,
} from "./Store.js";
import type { WorkspaceRow } from "../modules/workspace/records.js";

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
 * 后落的排在前面，同一毫秒按 id 定序。
 * 这里会出什么错：只按 `createdAt` 排，同一次里连写的两条行每次列出来的先后都可能不一样。
 */
function byNewestThenId(
  a: { readonly createdAt: number; readonly id: string },
  b: { readonly createdAt: number; readonly id: string },
): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 内存实现：重启即丢，库里那一份账在进程退出时一并消失。
 * 这里会出什么错：有人拿它跑真实使用，重启之后会话与消息一条都不剩。
 */
export class MemoryStore implements Store {
  /** 内存里没有「库文件」这种东西：没有版本，也就没有留档 */
  readonly archivedDatabase = undefined;
  private readonly workspaceRows = new Map<string, WorkspaceRow>();
  private readonly sessionRows = new Map<string, SessionRow>();
  private readonly sessionToolsRows = new Map<string, SessionTools>();
  private readonly messageRows = new Map<string, MessageSlot>();
  /** 每段会话里消息 id 的插入顺序：listBySession 的次序就是这一份 */
  private readonly messageSeq = new Map<string, string[]>();
  private readonly inboxRows = new Map<string, InboxSlot[]>();
  private readonly assetRows = new Map<string, AssetRow>();
  private readonly noticeRows = new Map<string, NoticeRow>();
  private readonly credentialRows = new Map<string, CredentialRow>();
  // 端点 / 文本模型 / 图片模型那三组实体（`TRD.md` §18.6）：Map 的插入序就是写入的先后，
  // 与 sqlite 那一份的 `ORDER BY rowid` 同一个次序
  private readonly endpointRows = new Map<string, EndpointRow>();
  private readonly modelRows = new Map<string, ModelRow>();
  private readonly imageModelRows = new Map<string, ImageModelRow>();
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

  readonly sessionTools: SessionToolsStore = {
    get: (sessionId) => this.sessionToolsRows.get(sessionId),
    put: (sessionId, tools) => {
      this.sessionToolsRows.set(sessionId, tools);
    },
    delete: (sessionId) => {
      this.sessionToolsRows.delete(sessionId);
    },
  };

  readonly sessionMessages: SessionMessagesStore = {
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
    /**
     * 改挂：只换归属，不换载荷、不动次序。
     * 两张表都要动 —— 载荷那一张按 id 存，会话内的次序那一张按会话存一份 id 数组；只改前者，
     * `listBySession` 还会从旧那一段的次序里读到它。搬过去的 id 接在目标那一段的次序后面：
     * 一份记忆搬过去仍按它原来的先后排。
     */
    reassign: (fromSessionId, toSessionId, options) => {
      const seq = this.messageSeq.get(fromSessionId);
      if (seq === undefined) return 0;
      // `keep` 那几条留在原会话里：把它们的 id 摆进一张表，搬的时候跳过去
      const kept = new Set(options?.keep ?? []);
      const moving = seq.filter((id) => !kept.has(id));
      const staying = seq.filter((id) => kept.has(id));
      if (staying.length === 0) this.messageSeq.delete(fromSessionId);
      else this.messageSeq.set(fromSessionId, staying);
      for (const id of moving) {
        const slot = this.messageRows.get(id);
        if (slot !== undefined) slot.sessionId = toSessionId;
      }
      const target = this.messageSeq.get(toSessionId);
      if (target === undefined) this.messageSeq.set(toSessionId, [...moving]);
      else target.push(...moving);
      return moving.length;
    },
    /**
     * 按 id 删一行：载荷那一张按 id 存，会话内的次序那一张按会话存一份 id 数组，两处都要摘 ——
     * 只摘载荷，`listBySession` 会把一个已经不在的行当成还在（它跳过取不到的 id，次序里那一格
     * 于是留着，那一段的次序从此多一个对不上载荷的空档）。
     */
    delete: (id) => {
      const known = this.messageRows.get(id);
      if (known === undefined) return false;
      this.messageRows.delete(id);
      const seq = this.messageSeq.get(known.sessionId);
      const at = seq === undefined ? -1 : seq.indexOf(id);
      if (at >= 0) seq!.splice(at, 1);
      return true;
    },
    deleteBySession: (sessionId) => {
      const seq = this.messageSeq.get(sessionId);
      if (seq === undefined) return;
      for (const id of seq) this.messageRows.delete(id);
      this.messageSeq.delete(sessionId);
    },
  };

  readonly sessionInbox: SessionInboxStore = {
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
    get: (id) => this.noticeRows.get(id),
    // 后落的排在前面；同一毫秒落的两行按 id 定序，否则两张先后来到同一毫秒的通知次序会飘
    list: () => [...this.noticeRows.values()].sort(byNewestThenId),
    listBySession: (sessionId) =>
      [...this.noticeRows.values()]
        .filter((row) => row.sessionId === sessionId)
        .sort(byNewestThenId),
    delete: (id) => {
      this.noticeRows.delete(id);
    },
    clear: () => {
      this.noticeRows.clear();
    },
    clearBySession: (sessionId) => {
      for (const [id, row] of this.noticeRows) {
        if (row.sessionId === sessionId) this.noticeRows.delete(id);
      }
    },
  };
  readonly credentials: CredentialsStore = {
    put: (row) => {
      this.credentialRows.set(row.id, row);
    },
    get: (id) => this.credentialRows.get(id),
    // 没有人明说摘要唯一：两行同摘要只可能来自同一串随机明文，而这一层与 sqlite 那一份都不拦它
    // （那边是一条普通索引，不是唯一索引），两边的行为因此一致
    byDigest: (digest) => {
      for (const row of this.credentialRows.values()) {
        if (row.digest === digest) return row;
      }
      return undefined;
    },
    list: () => [...this.credentialRows.values()].sort(byNewestThenId),
  };

  readonly endpoints: EndpointsStore = {
    put: (row) => {
      this.endpointRows.set(row.id, row);
    },
    get: (id) => this.endpointRows.get(id),
    list: () => [...this.endpointRows.values()],
    delete: (id) => this.endpointRows.delete(id),
  };
  readonly models: ModelsStore = {
    put: (row) => {
      this.modelRows.set(row.id, row);
    },
    get: (id) => this.modelRows.get(id),
    list: () => [...this.modelRows.values()],
    delete: (id) => this.modelRows.delete(id),
  };
  readonly imageModels: ImageModelsStore = {
    put: (row) => {
      this.imageModelRows.set(row.id, row);
    },
    get: (id) => this.imageModelRows.get(id),
    list: () => [...this.imageModelRows.values()],
    delete: (id) => this.imageModelRows.delete(id),
  };

  /**
   * 搜索：线性扫一遍，判据与 sqlite 那一份逐条对应（那边是 FTS + `LIKE` + SQL 里截片段，
   * 这边是 `search/text.ts` 的同一批函数）。同一批数据在两份存储上要给出同一批结果 ——
   * 顺序、片段、命中条数都一样，所以这里不另写一套「差不多」的匹配。
   *
   * 只有已经落库的行进结果：内存里没有第二处正文，消息表就是全部。
   */
  readonly search: SearchStore = {
    messages: (keyword, scope, limit) => {
      const matched: { hit: SearchHit; createdAt: number; seq: number }[] = [];

      for (const [id, slot] of this.messageRows) {
        // 隐藏消息不进结果（展开的 cwd、交接断点那几句）
        if (slot.message.hidden === true) continue;
        // 会话行不在时这条消息指不到任何一段：sqlite 那边是 JOIN 把这类孤儿行滤掉
        const session = this.sessionRows.get(slot.sessionId);
        if (session === undefined) continue;
        if (scope !== undefined && "sessionId" in scope && slot.sessionId !== scope.sessionId) {
          continue;
        }
        if (scope !== undefined && "workspaceId" in scope) {
          if (session.workspaceId !== scope.workspaceId) continue;
        }

        const text = searchTextOf(slot.message);
        if (!messageTextMatches(text, keyword)) continue;

        matched.push({
          hit: {
            messageId: id,
            sessionId: slot.sessionId,
            sessionName: session.name,
            snippet: snippetOf(text, keyword),
            message: slot.message,
          },
          createdAt: slot.message.createdAt,
          // `seq` 是会话内的先后（sqlite 那一列从 1 起算）：同一毫秒落的两条按它倒序
          seq: this.seqOf(slot.sessionId, id),
        });
      }

      return matched
        .sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq)
        .slice(0, limit)
        .map((entry) => entry.hit);
    },

    /**
     * 按名字搜会话：置顶优先、再按 `createdAt` 倒序，与 sqlite 那一句 ORDER BY 同一个判据。
     * 名字只走 `LIKE`（SQLite 的 LIKE 只折 ASCII 大小写），所以折叠按 `sessionNameMatches` 的口径。
     */
    sessions: (keyword, workspaceId, limit) =>
      [...this.sessionRows.values()]
        .filter((row) => workspaceId === undefined || row.workspaceId === workspaceId)
        .filter((row) => sessionNameMatches(row.name, keyword))
        .sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return b.createdAt - a.createdAt;
        })
        .slice(0, limit),
  };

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

  /**
   * 一条消息在它那一段里的序号：与 sqlite 那一列的取值同一档（那边是 `COALESCE(MAX(seq), 0) + 1`，
   * 这边是它在次序表里的位置）。
   * 删过一条之后两边的绝对值会差一格（sqlite 不回收旧 `seq`，这里的下标往前挪），而 `seq` 只用来
   * 给同一毫秒落的两条定序：相对先后两边一样，那条判据因此不受影响。
   */
  private seqOf(sessionId: string, messageId: string): number {
    const seq = this.messageSeq.get(sessionId);
    const at = seq === undefined ? -1 : seq.indexOf(messageId);
    return at + 1;
  }

  /** 内存实现没有事务可言：work 跑完就算，中途抛错也没有东西要回滚 */
  batch<T>(work: () => T): T {
    return work();
  }

  close(): void {
    this.workspaceRows.clear();
    this.sessionRows.clear();
    this.sessionToolsRows.clear();
    this.messageRows.clear();
    this.messageSeq.clear();
    this.inboxRows.clear();
    this.assetRows.clear();
    this.noticeRows.clear();
    this.credentialRows.clear();
    this.assetFiles.clear();
  }
}
