import type { AgentNS } from "@ai-zen/agents-core";

import type { AssetRow } from "../plugins/asset/records.js";
import type { CredentialRow } from "../plugins/credentials/records.js";
import type { NoticeRow } from "../plugins/notice/records.js";
import type { EndpointRow, ImageModelRow, TextModelRow } from "../plugins/models/records.js";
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

  listByWorkspace(workspaceId: string): SessionRow[];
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
  readonly createdAt: number;

  readonly priority: InboxPriority;
  readonly source?: InboxSource;

  readonly key?: string;
}

export interface SessionToolsStore {
  get(sessionId: string): SessionTools | undefined;

  put(sessionId: string, tools: SessionTools): void;
  delete(sessionId: string): void;
}

export interface SessionMessagesStore {
  upsert(sessionId: string, message: MessageRow): void;
  get(id: string): MessageRow | undefined;

  listBySession(sessionId: string, options?: { after?: string }): MessageRow[];

  insertAfter(sessionId: string, afterId: string, messages: readonly MessageRow[]): void;

  reassign(
    fromSessionId: string,
    toSessionId: string,
    options?: { readonly keep?: readonly string[] },
  ): number;

  byKey(sessionId: string, key: string): MessageRow | undefined;

  delete(id: string): boolean;
  deleteBySession(sessionId: string): void;
}

export interface SessionInboxStore {
  insert(sessionId: string, entry: InboxEntry): void;
  listBySession(sessionId: string): InboxEntry[];
  delete(id: string): void;

  clear(sessionId: string): number;
}

export interface NoticesStore {
  put(row: NoticeRow): void;

  get(id: string): NoticeRow | undefined;

  list(): NoticeRow[];

  listBySession(sessionId: string): NoticeRow[];

  delete(id: string): void;
  clear(): void;
  clearBySession(sessionId: string): void;
}

export interface EndpointsStore {
  get(id: string): EndpointRow | undefined;
  put(row: EndpointRow): void;
  list(): EndpointRow[];

  delete(id: string): boolean;
}

export interface ModelsStore {
  get(id: string): TextModelRow | undefined;
  put(row: TextModelRow): void;
  list(): TextModelRow[];
  delete(id: string): boolean;
}

export interface ImageModelsStore {
  get(id: string): ImageModelRow | undefined;
  put(row: ImageModelRow): void;
  list(): ImageModelRow[];
  delete(id: string): boolean;
}

export interface AssetsStore {
  get(id: string): AssetRow | undefined;
  put(row: AssetRow): void;
  delete(id: string): void;
  list(): AssetRow[];

  putFile(assetId: string, endpointId: string, fileId: string): void;
  fileIdOf(assetId: string, endpointId: string): string | undefined;
}

export interface CredentialsStore {
  put(row: CredentialRow): void;

  get(id: string): CredentialRow | undefined;

  byDigest(digest: string): CredentialRow | undefined;

  list(): CredentialRow[];
}

export interface SearchStore {
  messages(keyword: string, within: MessageSearchScope, limit: number): SearchHit[];

  sessions(keyword: string, workspaceId: string | undefined, limit: number): SessionRow[];
}

export interface Store {
  readonly workspaces: WorkspacesStore;
  readonly sessions: SessionsStore;

  readonly sessionTools: SessionToolsStore;

  readonly sessionMessages: SessionMessagesStore;

  readonly sessionInbox: SessionInboxStore;
  readonly notices: NoticesStore;
  readonly assets: AssetsStore;
  readonly credentials: CredentialsStore;
  readonly search: SearchStore;

  readonly endpoints: EndpointsStore;
  readonly models: ModelsStore;
  readonly imageModels: ImageModelsStore;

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
