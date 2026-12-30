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
  get(id: string): WorkspaceRow | undefined;

  byCwd(cwd: string): WorkspaceRow | undefined;
  put(row: WorkspaceRow): void;

  list(): WorkspaceRow[];
  delete(id: string): void;
}

export interface SessionsStore {
  get(id: string): SessionRow | undefined;
  put(row: SessionRow): void;

  list(): SessionRow[];

  listByWorkspace(workspace_id: string): SessionRow[];
  delete(id: string): void;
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
  get(session_id: string): SessionTools | undefined;

  put(session_id: string, tools: SessionTools): void;
  delete(session_id: string): void;
}

export interface SessionMessagesStore {
  upsert(session_id: string, message: MessageRow): void;
  get(id: string): MessageRow | undefined;

  listBySession(session_id: string, options?: { after?: string }): MessageRow[];

  window(
    session_id: string,
    message_id: string,
    options?: { before?: number; after?: number },
  ): MessageRow[] | undefined;

  insertAfter(session_id: string, afterId: string, messages: readonly MessageRow[]): void;

  reassign(
    from_session_id: string,
    to_session_id: string,
    options?: { readonly keep?: readonly string[] },
  ): number;

  byKey(session_id: string, key: string): MessageRow | undefined;

  delete(id: string): boolean;
  deleteBySession(session_id: string): void;
}

export interface SessionInboxStore {
  insert(session_id: string, entry: InboxEntry): void;
  listBySession(session_id: string): InboxEntry[];
  delete(id: string): void;

  clear(session_id: string): number;
}

export interface NoticesStore {
  put(row: NoticeRow): void;

  get(id: string): NoticeRow | undefined;

  list(): NoticeRow[];

  listBySession(session_id: string): NoticeRow[];

  delete(id: string): void;
  clear(): number;
  clearBySession(session_id: string): number;
}

export interface SchedulesStore {
  get(id: string): ScheduleRow | undefined;
  put(row: ScheduleRow): void;
  list(): ScheduleRow[];
  delete(id: string): boolean;
}

export interface AssetsStore {
  get(id: string): AssetRow | undefined;
  put(row: AssetRow): void;
  delete(id: string): void;
  list(): AssetRow[];

  putFile(asset_id: string, endpoint_id: string, fileId: string): void;
  fileIdOf(asset_id: string, endpoint_id: string): string | undefined;
}

export interface CredentialsStore {
  put(row: CredentialRow): void;

  get(id: string): CredentialRow | undefined;

  byDigest(digest: string): CredentialRow | undefined;

  list(): CredentialRow[];
}

export interface SearchStore {
  messages(keyword: string, within: MessageSearchScope, limit: number): SearchHit[];

  sessions(keyword: string, workspace_id: string | undefined, limit: number): SessionRow[];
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
  batch<T>(work: () => T): T;
  close(): void;
}

export interface Blobs {
  has(id: string): Promise<boolean>;
  get(id: string): Promise<Uint8Array | undefined>;
  put(id: string, bytes: Uint8Array): Promise<void>;

  pathOf(id: string): string | undefined;
  delete(id: string): Promise<void>;
}
