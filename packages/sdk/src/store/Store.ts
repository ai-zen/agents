import type { AgentNS } from "@ai-zen/agents-core";

import type { AssetRow } from "../plugins/asset/records.js";
import type { CredentialRow } from "../plugins/credentials/records.js";
import type { NoticeRow } from "../plugins/notice/records.js";
import type { ScheduleRow } from "../plugins/schedules/records.js";
import type { MessageSearchScope, SearchHit } from "../plugins/search/records.js";
import type { SessionRow } from "../plugins/session/records.js";
import type { SessionTools } from "../plugins/session/tools.js";
import type { WorkspaceRow } from "../plugins/workspace/records.js";

import type { ArchivedDatabase } from "./archived.js";

export interface WorkspacesStore {
  get(id: string): Promise<WorkspaceRow | undefined>;

  byCwd(cwd: string): Promise<WorkspaceRow | undefined>;
  put(row: WorkspaceRow): Promise<void>;

  list(): Promise<WorkspaceRow[]>;
  delete(id: string): Promise<void>;
}

export interface SessionsStore {
  get(id: string): Promise<SessionRow | undefined>;
  put(row: SessionRow): Promise<void>;

  list(): Promise<SessionRow[]>;

  listByWorkspace(workspace_id: string): Promise<SessionRow[]>;
  delete(id: string): Promise<void>;
}

export interface MessageRow extends AgentNS.Message {
  readonly key?: string;
}

export type InboxPriority = AgentNS.InboxEntryWithContent["priority"];
export type InboxSource = AgentNS.MessageSource;

export interface InboxEntry {
  readonly id: string;

  readonly content: AgentNS.MessageContent;
  readonly created_at: number;

  readonly priority: InboxPriority;
  readonly source?: InboxSource;

  readonly key?: string;
}

export interface SessionToolsStore {
  get(session_id: string): Promise<SessionTools | undefined>;

  put(session_id: string, tools: SessionTools): Promise<void>;
  delete(session_id: string): Promise<void>;
}

export interface SessionMessagesStore {
  upsert(session_id: string, message: MessageRow): Promise<void>;
  get(id: string): Promise<MessageRow | undefined>;

  listBySession(session_id: string, options?: { after?: string }): Promise<MessageRow[]>;

  window(
    session_id: string,
    message_id: string,
    options?: { before?: number; after?: number },
  ): Promise<MessageRow[] | undefined>;

  insertAfter(session_id: string, afterId: string, messages: readonly MessageRow[]): Promise<void>;

  reassign(
    from_session_id: string,
    to_session_id: string,
    options?: { readonly keep?: readonly string[] },
  ): Promise<number>;

  byKey(session_id: string, key: string): Promise<MessageRow | undefined>;

  delete(id: string): Promise<boolean>;
  deleteBySession(session_id: string): Promise<void>;
}

export interface SessionInboxStore {
  insert(session_id: string, entry: InboxEntry): Promise<void>;
  listBySession(session_id: string): Promise<InboxEntry[]>;
  delete(id: string): Promise<void>;

  clear(session_id: string): Promise<number>;
}

export interface NoticesStore {
  put(row: NoticeRow): Promise<void>;

  get(id: string): Promise<NoticeRow | undefined>;

  list(): Promise<NoticeRow[]>;

  listBySession(session_id: string): Promise<NoticeRow[]>;

  delete(id: string): Promise<void>;
  clear(): Promise<number>;
  clearBySession(session_id: string): Promise<number>;
}

export interface SchedulesStore {
  get(id: string): Promise<ScheduleRow | undefined>;
  put(row: ScheduleRow): Promise<void>;
  list(): Promise<ScheduleRow[]>;
  delete(id: string): Promise<boolean>;
}

export interface AssetsStore {
  get(id: string): Promise<AssetRow | undefined>;
  put(row: AssetRow): Promise<void>;
  delete(id: string): Promise<void>;
  list(): Promise<AssetRow[]>;

  putFile(asset_id: string, endpoint_id: string, fileId: string): Promise<void>;
  fileIdOf(asset_id: string, endpoint_id: string): Promise<string | undefined>;
}

export interface CredentialsStore {
  put(row: CredentialRow): Promise<void>;

  get(id: string): Promise<CredentialRow | undefined>;

  byDigest(digest: string): Promise<CredentialRow | undefined>;

  list(): Promise<CredentialRow[]>;
}

export interface SearchStore {
  messages(keyword: string, within: MessageSearchScope, limit: number): Promise<SearchHit[]>;

  sessions(keyword: string, workspace_id: string | undefined, limit: number): Promise<SessionRow[]>;
}

export interface Store {
  readonly workspaces: WorkspacesStore;
  readonly sessions: SessionsStore;

  readonly sessionTools: SessionToolsStore;

  readonly sessionMessages: SessionMessagesStore;

  readonly sessionInbox: SessionInboxStore;
  readonly notices: NoticesStore;
  readonly schedules: SchedulesStore;
  readonly assets: AssetsStore;
  readonly credentials: CredentialsStore;
  readonly search: SearchStore;

  readonly archivedDatabase: ArchivedDatabase | undefined;
  batch<T>(work: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface Blobs {
  has(id: string): Promise<boolean>;
  get(id: string): Promise<Uint8Array | undefined>;
  put(id: string, bytes: Uint8Array): Promise<void>;

  pathOf(id: string): string | undefined;
  delete(id: string): Promise<void>;
}
