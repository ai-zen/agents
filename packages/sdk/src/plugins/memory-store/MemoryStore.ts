import type { AssetRow } from "../asset/records.js";
import type { CredentialRow } from "../credentials/records.js";
import type { NoticeRow } from "../notice/records.js";
import { messageTextMatches, searchTextOf, sessionNameMatches, snippetOf } from "../search/text.js";
import type { SearchHit } from "../search/records.js";
import type { EndpointRow, ImageModelRow, TextModelRow } from "../models/records.js";
import type { SessionRow } from "../session/records.js";
import type { SessionTools } from "../session/tools.js";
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
} from "../../store/Store.js";
import type { WorkspaceRow } from "../workspace/records.js";

interface MessageSlot {
  sessionId: string;
  message: MessageRow;
}

interface InboxSlot {
  id: string;
  entry: InboxEntry;
}

function byPinnedThenUpdated(a: SessionRow, b: SessionRow): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return b.createdAt - a.createdAt;
}

function byNewestThenId(
  a: { readonly createdAt: number; readonly id: string },
  b: { readonly createdAt: number; readonly id: string },
): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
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
  private readonly credentialRows = new Map<string, CredentialRow>();

  private readonly endpointRows = new Map<string, EndpointRow>();
  private readonly modelRows = new Map<string, TextModelRow>();
  private readonly imageModelRows = new Map<string, ImageModelRow>();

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
          throw new Error(`a workspace row already exists for this directory: ${row.cwd}`);
        }
      }
      this.workspaceRows.set(row.id, row);
    },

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

      if (known) return;
      const seq = this.messageSeq.get(sessionId);
      if (seq === undefined) {
        this.messageSeq.set(sessionId, [message.id]);
        return;
      }
      seq.push(message.id);
    },
    insertAfter: (sessionId, afterId, messages) => {
      for (const message of messages) this.messageRows.set(message.id, { sessionId, message });

      const seq = this.messageSeq.get(sessionId);
      const ids = messages.map((message) => message.id);
      if (seq === undefined) {
        this.messageSeq.set(sessionId, ids);
        return;
      }
      const at = seq.indexOf(afterId);
      if (at < 0) seq.push(...ids);
      else seq.splice(at + 1, 0, ...ids);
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

    reassign: (fromSessionId, toSessionId, options) => {
      const seq = this.messageSeq.get(fromSessionId);
      if (seq === undefined) return 0;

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

  readonly notices: NoticesStore = {
    put: (row) => {
      this.noticeRows.set(row.id, row);
    },
    get: (id) => this.noticeRows.get(id),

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

  readonly search: SearchStore = {
    messages: (keyword, scope, limit) => {
      const matched: { hit: SearchHit; createdAt: number; seq: number }[] = [];

      for (const [id, slot] of this.messageRows) {
        if (slot.message.hidden === true) continue;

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

          seq: this.seqOf(slot.sessionId, id),
        });
      }

      return matched
        .sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq)
        .slice(0, limit)
        .map((entry) => entry.hit);
    },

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
      this.assetFiles.delete(id);
      this.assetRows.delete(id);
    },

    list: () => [...this.assetRows.values()].sort((a, b) => b.createdAt - a.createdAt),
    putFile: (assetId, endpointId, fileId) => {
      const byEndpoint = this.assetFiles.get(assetId);
      if (byEndpoint === undefined) this.assetFiles.set(assetId, new Map([[endpointId, fileId]]));
      else byEndpoint.set(endpointId, fileId);
    },
    fileIdOf: (assetId, endpointId) => this.assetFiles.get(assetId)?.get(endpointId),
  };

  private seqOf(sessionId: string, messageId: string): number {
    const seq = this.messageSeq.get(sessionId);
    const at = seq === undefined ? -1 : seq.indexOf(messageId);
    return at + 1;
  }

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
