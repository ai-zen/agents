import type { AssetRow } from "../asset/records.js";
import type { CredentialRow } from "../credentials/records.js";
import type { NoticeRow } from "../notice/records.js";
import type { ScheduleRow } from "../schedules/records.js";
import { messageTextMatches, searchTextOf, sessionNameMatches, snippetOf } from "../search/text.js";
import type { SearchHit } from "../search/records.js";
import type { SessionRow } from "../session/records.js";
import type { SessionTools } from "../session/tools.js";
import type {
  AssetsStore,
  CredentialsStore,
  InboxEntry,
  SessionInboxStore,
  MessageRow,
  SessionMessagesStore,
  NoticesStore,
  SchedulesStore,
  SearchStore,
  SessionToolsStore,
  SessionsStore,
  Store,
  WorkspacesStore,
} from "../../store/Store.js";
import type { WorkspaceRow } from "../workspace/records.js";

interface MessageSlot {
  session_id: string;
  message: MessageRow;
}

interface InboxSlot {
  id: string;
  entry: InboxEntry;
}

function byPinnedThenUpdated(a: SessionRow, b: SessionRow): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.updated_at !== b.updated_at) return b.updated_at - a.updated_at;
  return b.created_at - a.created_at;
}

function byNewestThenId(
  a: { readonly created_at: number; readonly id: string },
  b: { readonly created_at: number; readonly id: string },
): number {
  if (a.created_at !== b.created_at) return b.created_at - a.created_at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export class MemoryStore implements Store {
  readonly archivedDatabase = undefined;
  private readonly workspaceRows = new Map<string, WorkspaceRow>();
  private readonly sessionRows = new Map<string, SessionRow>();
  private readonly sessionToolsRows = new Map<string, SessionTools>();
  private readonly messageRows = new Map<string, MessageSlot>();

  private readonly messageSeq = new Map<string, string[]>();
  private readonly inboxRows = new Map<string, InboxSlot[]>();
  private readonly assetRows = new Map<string, AssetRow>();
  private readonly noticeRows = new Map<string, NoticeRow>();
  private readonly scheduleRows = new Map<string, ScheduleRow>();
  private readonly credentialRows = new Map<string, CredentialRow>();

  private readonly assetFiles = new Map<string, Map<string, string>>();

  readonly workspaces: WorkspacesStore = {
    get: async (id) => this.workspaceRows.get(id),
    byCwd: async (cwd) => {
      for (const row of this.workspaceRows.values()) {
        if (row.cwd === cwd) return row;
      }
      return undefined;
    },
    put: async (row) => {
      for (const existing of this.workspaceRows.values()) {
        if (existing.id !== row.id && existing.cwd === row.cwd) {
          throw new Error(`a workspace row already exists for this directory: ${row.cwd}`);
        }
      }
      this.workspaceRows.set(row.id, row);
    },

    list: async () =>
      [...this.workspaceRows.values()].sort(
        (a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      ),
    delete: async (id) => {
      this.workspaceRows.delete(id);
    },
  };

  readonly sessions: SessionsStore = {
    get: async (id) => this.sessionRows.get(id),
    put: async (row) => {
      this.sessionRows.set(row.id, row);
    },

    list: async () => [...this.sessionRows.values()].sort(byPinnedThenUpdated),
    listByWorkspace: async (workspace_id) =>
      [...this.sessionRows.values()]
        .filter((row) => row.workspace_id === workspace_id)
        .sort(byPinnedThenUpdated),
    delete: async (id) => {
      this.sessionRows.delete(id);
    },
  };

  readonly sessionTools: SessionToolsStore = {
    get: async (session_id) => this.sessionToolsRows.get(session_id),
    put: async (session_id, tools) => {
      this.sessionToolsRows.set(session_id, tools);
    },
    delete: async (session_id) => {
      this.sessionToolsRows.delete(session_id);
    },
  };

  readonly sessionMessages: SessionMessagesStore = {
    upsert: async (session_id, message) => {
      const known = this.messageRows.has(message.id);
      this.messageRows.set(message.id, { session_id, message });

      if (known) return;
      const seq = this.messageSeq.get(session_id);
      if (seq === undefined) {
        this.messageSeq.set(session_id, [message.id]);
        return;
      }
      seq.push(message.id);
    },
    insertAfter: async (session_id, afterId, messages) => {
      for (const message of messages) this.messageRows.set(message.id, { session_id, message });

      const seq = this.messageSeq.get(session_id);
      const ids = messages.map((message) => message.id);
      if (seq === undefined) {
        this.messageSeq.set(session_id, ids);
        return;
      }
      const at = seq.indexOf(afterId);
      if (at < 0) seq.push(...ids);
      else seq.splice(at + 1, 0, ...ids);
    },
    get: async (id) => this.messageRows.get(id)?.message,
    listBySession: async (session_id, options) => {
      const seq = this.messageSeq.get(session_id);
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
    window: async (session_id, message_id, options) => {
      const seq = this.messageSeq.get(session_id);
      if (seq === undefined) return undefined;
      const at = seq.indexOf(message_id);
      if (at < 0) return undefined;
      const before = Math.max(0, options?.before ?? 0);
      const after = Math.max(0, options?.after ?? 0);
      const out: MessageRow[] = [];
      for (const id of seq.slice(Math.max(0, at - before), at + after + 1)) {
        const message = this.messageRows.get(id)?.message;
        if (message !== undefined) out.push(message);
      }
      return out;
    },
    byKey: async (session_id, key) => {
      const seq = this.messageSeq.get(session_id);
      if (seq === undefined) return undefined;
      for (const id of seq) {
        const message = this.messageRows.get(id)?.message;
        if (message?.key === key) return message;
      }
      return undefined;
    },

    reassign: async (from_session_id, to_session_id, options) => {
      const seq = this.messageSeq.get(from_session_id);
      if (seq === undefined) return 0;

      const kept = new Set(options?.keep ?? []);
      const moving = seq.filter((id) => !kept.has(id));
      const staying = seq.filter((id) => kept.has(id));
      if (staying.length === 0) this.messageSeq.delete(from_session_id);
      else this.messageSeq.set(from_session_id, staying);
      for (const id of moving) {
        const slot = this.messageRows.get(id);
        if (slot !== undefined) slot.session_id = to_session_id;
      }
      const target = this.messageSeq.get(to_session_id);
      if (target === undefined) this.messageSeq.set(to_session_id, [...moving]);
      else target.push(...moving);
      return moving.length;
    },

    delete: async (id) => {
      const known = this.messageRows.get(id);
      if (known === undefined) return false;
      this.messageRows.delete(id);
      const seq = this.messageSeq.get(known.session_id);
      const at = seq === undefined ? -1 : seq.indexOf(id);
      if (at >= 0) seq!.splice(at, 1);
      return true;
    },
    deleteBySession: async (session_id) => {
      const seq = this.messageSeq.get(session_id);
      if (seq === undefined) return;
      for (const id of seq) this.messageRows.delete(id);
      this.messageSeq.delete(session_id);
    },
  };

  readonly sessionInbox: SessionInboxStore = {
    insert: async (session_id, entry) => {
      const list = this.inboxRows.get(session_id);
      if (list === undefined) {
        this.inboxRows.set(session_id, [{ id: entry.id, entry }]);
        return;
      }
      list.push({ id: entry.id, entry });
    },
    listBySession: async (session_id) => {
      const list = this.inboxRows.get(session_id);
      if (list === undefined) return [];
      return list.map((slot) => slot.entry);
    },
    delete: async (id) => {
      for (const [session_id, list] of this.inboxRows) {
        const at = list.findIndex((slot) => slot.id === id);
        if (at < 0) continue;
        list.splice(at, 1);
        if (list.length === 0) this.inboxRows.delete(session_id);
        return;
      }
    },
    clear: async (session_id) => {
      const cleared = this.inboxRows.get(session_id)?.length ?? 0;
      this.inboxRows.delete(session_id);
      return cleared;
    },
  };

  readonly notices: NoticesStore = {
    put: async (row) => {
      this.noticeRows.set(row.id, row);
    },
    get: async (id) => this.noticeRows.get(id),

    list: async () => [...this.noticeRows.values()].sort(byNewestThenId),
    listBySession: async (session_id) =>
      [...this.noticeRows.values()]
        .filter((row) => row.session_id === session_id)
        .sort(byNewestThenId),
    delete: async (id) => {
      this.noticeRows.delete(id);
    },
    clear: async () => {
      const cleared = this.noticeRows.size;
      this.noticeRows.clear();
      return cleared;
    },
    clearBySession: async (session_id) => {
      let cleared = 0;
      for (const [id, row] of this.noticeRows) {
        if (row.session_id === session_id) {
          this.noticeRows.delete(id);
          cleared += 1;
        }
      }
      return cleared;
    },
  };
  readonly schedules: SchedulesStore = {
    get: async (id) => this.scheduleRows.get(id),
    put: async (row) => {
      this.scheduleRows.set(row.id, row);
    },
    list: async () =>
      [...this.scheduleRows.values()].sort(
        (a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      ),
    delete: async (id) => this.scheduleRows.delete(id),
  };

  readonly credentials: CredentialsStore = {
    put: async (row) => {
      this.credentialRows.set(row.id, row);
    },
    get: async (id) => this.credentialRows.get(id),

    byDigest: async (digest) => {
      for (const row of this.credentialRows.values()) {
        if (row.digest === digest) return row;
      }
      return undefined;
    },
    list: async () => [...this.credentialRows.values()].sort(byNewestThenId),
  };

  readonly search: SearchStore = {
    messages: async (keyword, scope, limit) => {
      const matched: { hit: SearchHit; created_at: number; seq: number }[] = [];
      const seqById = new Map<string, number>();
      for (const ids of this.messageSeq.values()) {
        ids.forEach((message_id, at) => seqById.set(message_id, at + 1));
      }

      for (const [id, slot] of this.messageRows) {
        if (slot.message.hidden === true) continue;

        const session = this.sessionRows.get(slot.session_id);
        if (session === undefined) continue;
        if (scope !== undefined && "session_ids" in scope) {
          if (!scope.session_ids.includes(slot.session_id)) continue;
        } else if (scope !== undefined && "session_id" in scope) {
          if (slot.session_id !== scope.session_id) continue;
        } else if (scope !== undefined && "workspace_id" in scope) {
          if (session.workspace_id !== scope.workspace_id) continue;
        }

        const text = searchTextOf(slot.message);
        if (!messageTextMatches(text, keyword)) continue;

        matched.push({
          hit: {
            message_id: id,
            session_id: slot.session_id,
            session_name: session.name,
            snippet: snippetOf(text, keyword),
            message: slot.message,
          },
          created_at: slot.message.created_at,

          seq: seqById.get(id) ?? 0,
        });
      }

      return matched
        .sort((a, b) => b.created_at - a.created_at || b.seq - a.seq)
        .slice(0, limit)
        .map((entry) => entry.hit);
    },

    sessions: async (keyword, workspace_id, limit) =>
      [...this.sessionRows.values()]
        .filter((row) => workspace_id === undefined || row.workspace_id === workspace_id)
        .filter((row) => sessionNameMatches(row.name, keyword))
        .sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return b.created_at - a.created_at;
        })
        .slice(0, limit),
  };

  readonly assets: AssetsStore = {
    get: async (id) => this.assetRows.get(id),
    put: async (row) => {
      this.assetRows.set(row.id, row);
    },
    delete: async (id) => {
      this.assetFiles.delete(id);
      this.assetRows.delete(id);
    },

    list: async () => [...this.assetRows.values()].sort((a, b) => b.created_at - a.created_at),
    putFile: async (asset_id, endpoint_id, fileId) => {
      const byEndpoint = this.assetFiles.get(asset_id);
      if (byEndpoint === undefined) this.assetFiles.set(asset_id, new Map([[endpoint_id, fileId]]));
      else byEndpoint.set(endpoint_id, fileId);
    },
    fileIdOf: async (asset_id, endpoint_id) => this.assetFiles.get(asset_id)?.get(endpoint_id),
  };

  async batch<T>(work: () => Promise<T>): Promise<T> {
    return await work();
  }

  async close(): Promise<void> {
    this.workspaceRows.clear();
    this.sessionRows.clear();
    this.sessionToolsRows.clear();
    this.messageRows.clear();
    this.messageSeq.clear();
    this.inboxRows.clear();
    this.assetRows.clear();
    this.noticeRows.clear();
    this.scheduleRows.clear();
    this.credentialRows.clear();
    this.assetFiles.clear();
  }
}
