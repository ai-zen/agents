import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import type { AgentNS } from "@ai-zen/agents-core";

import { writeModelsDocumentSync } from "../models/file.js";

import { stderrLog, type Log } from "../../app/ports.js";
import { DATA_GENERATION } from "../../app/generation.js";
import { assetRowSchema } from "../asset/records.js";
import { credentialRowSchema, type CredentialRow } from "../credentials/records.js";
import { noticeRowSchema, type NoticeRow } from "../notice/records.js";
import { SNIPPET_LEAD, SNIPPET_LENGTH, TRIGRAM_MIN_LENGTH, searchTextOf } from "../search/text.js";
import { sessionRowSchema, type SessionRow } from "../session/records.js";
import { sessionToolsSchema } from "../session/tools.js";
import { workspaceRowSchema, type WorkspaceRow } from "../workspace/records.js";
import type { ArchivedDatabase } from "../../store/archived.js";
import type {
  AssetsStore,
  CredentialsStore,
  InboxEntry,
  SessionInboxStore,
  MessageRow,
  SessionMessagesStore,
  NoticesStore,
  SearchStore,
  SessionsStore,
  SessionToolsStore,
  Store,
  WorkspacesStore,
} from "../../store/Store.js";

const IN_MEMORY = ":memory:";

const SCHEMA_VERSION = 7;

const PREVIOUS_SCHEMA_VERSION = 6;

const SCHEMA_VERSION_KEY = "schema_version";

const DATABASE_SUFFIXES = ["", "-wal", "-shm"] as const;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS workspaces (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    cwd       TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.cwd')) STORED,
    createdAt INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );
  CREATE UNIQUE INDEX IF NOT EXISTS workspaces_cwd ON workspaces (cwd);

  CREATE TABLE IF NOT EXISTS sessions (
    id          TEXT    PRIMARY KEY,
    payload     TEXT    NOT NULL,
    workspaceId TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.workspaceId')) STORED REFERENCES workspaces (id) ON DELETE CASCADE,
    pinned      INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.pinned')) STORED,
    updatedAt   INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.updatedAt')) STORED,
    createdAt   INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );

  CREATE TABLE IF NOT EXISTS session_tools (
    sessionId TEXT PRIMARY KEY,
    payload   TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS session_messages (
    id         TEXT    PRIMARY KEY,
    sessionId  TEXT    NOT NULL,
    seq        INTEGER NOT NULL,
    payload    TEXT    NOT NULL,
    searchText TEXT    NOT NULL DEFAULT '',
    hidden     INTEGER GENERATED ALWAYS AS (COALESCE(json_extract(payload, '$.hidden'), 0)) STORED,
    createdAt  INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );

  CREATE VIRTUAL TABLE IF NOT EXISTS session_messages_fts USING fts5 (
    searchText,
    content='session_messages',
    content_rowid='rowid',
    tokenize='trigram'
  );
  CREATE TRIGGER IF NOT EXISTS session_messages_fts_after_insert AFTER INSERT ON session_messages BEGIN
    INSERT INTO session_messages_fts (rowid, searchText) VALUES (new.rowid, new.searchText);
  END;
  CREATE TRIGGER IF NOT EXISTS session_messages_fts_after_delete AFTER DELETE ON session_messages BEGIN
    INSERT INTO session_messages_fts (session_messages_fts, rowid, searchText)
      VALUES ('delete', old.rowid, old.searchText);
  END;
  CREATE TRIGGER IF NOT EXISTS session_messages_fts_after_update AFTER UPDATE OF searchText ON session_messages BEGIN
    INSERT INTO session_messages_fts (session_messages_fts, rowid, searchText)
      VALUES ('delete', old.rowid, old.searchText);
    INSERT INTO session_messages_fts (rowid, searchText) VALUES (new.rowid, new.searchText);
  END;

  CREATE TABLE IF NOT EXISTS session_inbox (
    id        TEXT    PRIMARY KEY,
    sessionId TEXT    NOT NULL,
    seq       INTEGER NOT NULL,
    payload   TEXT    NOT NULL,
    priority  TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.priority')) STORED
  );

  CREATE TABLE IF NOT EXISTS assets (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    sha256    TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.sha256')) STORED,
    createdAt INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );
  CREATE UNIQUE INDEX IF NOT EXISTS assets_sha256 ON assets (sha256);

  CREATE TABLE IF NOT EXISTS asset_files (
    assetId    TEXT NOT NULL,
    endpointId TEXT NOT NULL,
    fileId     TEXT NOT NULL,
    PRIMARY KEY (assetId, endpointId)
  );

  CREATE TABLE IF NOT EXISTS notices (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    sessionId TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.sessionId')) STORED,
    createdAt INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );
  CREATE INDEX IF NOT EXISTS notices_order ON notices (createdAt DESC, id);
  CREATE INDEX IF NOT EXISTS notices_session ON notices (sessionId, createdAt DESC, id);

  CREATE TABLE IF NOT EXISTS credentials (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    digest    TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.digest')) STORED,
    createdAt INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );
  CREATE INDEX IF NOT EXISTS credentials_digest ON credentials (digest);

  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

const SNIPPET = `CASE
      WHEN instr(m.searchText, ?) > 0
        THEN substr(m.searchText, max(1, instr(m.searchText, ?) - ${SNIPPET_LEAD}), ${SNIPPET_LENGTH})
      ELSE substr(m.searchText, 1, ${SNIPPET_LENGTH})
    END AS snippet`;

function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function jsonOf(row: Record<string, SQLOutputValue>): unknown {
  const payload = row.payload;
  if (typeof payload !== "string") {
    throw new Error(`the payload column that was read is not a string: ${String(payload)}`);
  }
  return JSON.parse(payload) as unknown;
}

function jsonOfRow(row: Record<string, SQLOutputValue> | undefined): unknown {
  return row === undefined ? undefined : jsonOf(row);
}

function idOfPayload(payload: unknown, what: string, sessionId: string): string {
  const id = (payload as { id?: unknown } | null | undefined)?.id;
  if (typeof id !== "string") {
    throw new Error(`${what} has no string id, and the SQLite store indexes by id: ${sessionId}`);
  }
  return id;
}

function userVersionOf(db: DatabaseSync): number {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  return typeof version === "number" ? version : 0;
}

type SchemaVersionReading =
  { readonly ok: true; readonly version: number } | { readonly ok: false; readonly why: string };

function metaValueOf(db: DatabaseSync, key: string): string | undefined {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      { value?: unknown } | undefined;
    return typeof row?.value === "string" ? row.value : undefined;
  } catch {
    return undefined;
  }
}

function schemaVersionOf(db: DatabaseSync): SchemaVersionReading {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(SCHEMA_VERSION_KEY) as
      { value?: unknown } | undefined;
    if (row === undefined) {
      return { ok: false, why: `meta 表中没有 ${SCHEMA_VERSION_KEY} 记录` };
    }
    const version = Number(row.value);
    if (!Number.isFinite(version)) {
      return {
        ok: false,
        why: `meta 表中 ${SCHEMA_VERSION_KEY} 的值 ${JSON.stringify(row.value)} 不是数字`,
      };
    }
    return { ok: true, version };
  } catch (cause) {
    return { ok: false, why: `读取 meta 表失败：${describeCause(cause)}` };
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    const code = (cause as { code?: unknown }).code;
    return typeof code === "string" || typeof code === "number"
      ? `${cause.name}(${String(code)}): ${cause.message}`
      : `${cause.name}: ${cause.message}`;
  }
  return String(cause);
}

const STORE_LOG = "store.log";

function appendStoreLog(file: string, lines: readonly string[]): void {
  if (file === IN_MEMORY) return;
  try {
    const target = join(dirname(resolve(file)), "logs", STORE_LOG);
    mkdirSync(dirname(target), { recursive: true });
    const at = new Date().toISOString();
    appendFileSync(target, lines.map((line) => `${at} ${line}\n`).join(""));
  } catch {}
}

function removeDatabaseFiles(file: string): void {
  if (file === IN_MEMORY) return;
  for (const suffix of DATABASE_SUFFIXES) rmSync(`${file}${suffix}`, { force: true });
}

function hasBytes(file: string): boolean {
  if (file === IN_MEMORY) return false;
  try {
    return statSync(file).size > 0;
  } catch {
    return false;
  }
}

function archiveDatabase(file: string): string {
  const base = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  let target = base;
  for (let index = 1; existsSync(target); index += 1) target = `${base}-${index}`;

  renameSync(file, target);
  for (const suffix of DATABASE_SUFFIXES) {
    if (suffix === "") continue;
    if (existsSync(`${file}${suffix}`)) renameSync(`${file}${suffix}`, `${target}${suffix}`);
  }
  return target;
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

function payloadRowsOf(db: DatabaseSync, table: string): Record<string, unknown>[] {
  if (!tableExists(db, table)) return [];
  const rows = db.prepare(`SELECT payload FROM ${table} ORDER BY rowid`).all();
  return rows.map((row) => {
    const payload = row.payload;
    if (typeof payload !== "string") {
      throw new Error(`${table} 的行没有字符串 payload`);
    }
    const parsed = JSON.parse(payload) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`${table} 的行 payload 不是 JSON 对象`);
    }
    return parsed as Record<string, unknown>;
  });
}

function migrateCatalogTables(
  db: DatabaseSync,
  file: string,
  t: Translator,
  ledger: string[],
): void {
  const modelsPath = join(dirname(resolve(file)), "models.json");
  const endpoints = payloadRowsOf(db, "endpoints");
  const textModels = payloadRowsOf(db, "models");
  const imageModels = payloadRowsOf(db, "image_models");
  const anyRows = endpoints.length + textModels.length + imageModels.length > 0;
  const hasFile = existsSync(modelsPath);

  if (!hasFile && anyRows) {
    try {
      writeModelsDocumentSync(modelsPath, { endpoints, textModels, imageModels });
    } catch (cause) {
      throw new Error(
        t("无法把旧模型目录导出到「{path}」：{why}；数据库未改动", {
          path: modelsPath,
          why: describeCause(cause),
        }),
      );
    }
    ledger.push(`旧模型目录表导出到 ${modelsPath}（endpoints=${endpoints.length} / textModels=${textModels.length} / imageModels=${imageModels.length}）`);
  } else if (hasFile) {
    ledger.push(`「${modelsPath}」已存在：直接删除旧模型目录表（不覆盖该文件）`);
  } else {
    ledger.push("旧模型目录表没有记录：直接删除");
  }

  db.exec("BEGIN");
  try {
    db.exec(
      "DROP TABLE IF EXISTS endpoints; DROP TABLE IF EXISTS models; DROP TABLE IF EXISTS image_models;",
    );
    db.prepare(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(SCHEMA_VERSION_KEY, String(SCHEMA_VERSION));
    db.exec("COMMIT");
  } catch (cause) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw cause;
  }
}

function openSchema(
  file: string,
  log: Log,
  t: Translator,
): {
  readonly db: DatabaseSync;
  readonly archived: ArchivedDatabase | undefined;
} {
  if (file !== IN_MEMORY) mkdirSync(dirname(resolve(file)), { recursive: true });

  const bytes = hasBytes(file) ? statSync(file).size : 0;
  const hadBytes = bytes > 0;
  let db = new DatabaseSync(file);
  let archived: ArchivedDatabase | undefined;

  const ledger: string[] = [`open "${file}"（磁盘上 ${bytes} 字节）`];

  let generation: number | undefined;
  try {
    generation = userVersionOf(db);
  } catch (cause) {
    generation = undefined;
    ledger.push(`无法读取 user_version：${describeCause(cause)}`);
  }
  ledger.push(`user_version=${String(generation)}（当前要求的版本为 ${String(DATA_GENERATION)}）`);
  if (generation !== undefined && generation !== 0 && generation !== DATA_GENERATION) {
    ledger.push(`拒绝打开：user_version ${String(generation)} 与当前版本不符（不归档、不重建）`);
    db.close();
    appendStoreLog(file, ledger);
    throw new Error(
      t(
        "「{file}」中的数据库不是当前版本：其 user_version 为 {found}，当前版本为 {wanted}。请移走该文件（或将 user_version 改回 {wanted}）后重试——当前版本不会读取它，也不会自动替换。",
        { file, found: String(generation), wanted: String(DATA_GENERATION) },
      ),
    );
  }

  if (!hadBytes) {
    ledger.push("磁盘上没有旧数据库（文件不存在或为 0 字节）：按当前版本直接创建");
    db.close();
    removeDatabaseFiles(file);
    db = new DatabaseSync(file);
  } else {
    const reading = schemaVersionOf(db);
    if (!reading.ok) {
      ledger.push(`无法读取 schema_version（${reading.why}）——拒绝打开：不归档、不重建`);
      db.close();
      appendStoreLog(file, ledger);
      throw new Error(
        t(
          "「{file}」无法读取数据库结构版本：{why}。该文件保持不变（不归档，也不创建空库）—— 请先确认其来源，再决定如何处理。",
          { file, why: reading.why },
        ),
      );
    }
    ledger.push(`schema_version=${reading.version}（当前要求的版本为 ${SCHEMA_VERSION}）`);
    if (reading.version === PREVIOUS_SCHEMA_VERSION) {
      try {
        migrateCatalogTables(db, file, t, ledger);
      } catch (cause) {
        db.close();
        appendStoreLog(file, ledger);
        throw cause;
      }
      ledger.push(`旧版本迁移完成：schema_version=${SCHEMA_VERSION}`);
    } else if (reading.version !== SCHEMA_VERSION) {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch {}
      db.close();
      const kept = archiveDatabase(file);
      archived = { file, archived: kept };
      ledger.push(`版本不同（${reading.version} ≠ ${SCHEMA_VERSION}）——归档为 ${kept}，并创建空库`);

      log.warn(
        t(
          "无法使用「{file}」：它的数据库结构版本为 {version}，不是 {wanted}；已将其归档为「{archived}」，并新建了一个空库",
          { file, version: reading.version, wanted: SCHEMA_VERSION, archived: kept },
        ),
      );
      db = new DatabaseSync(file);
    } else {
      ledger.push("版本一致，直接使用");
    }
  }

  db.exec("PRAGMA foreign_keys = ON");

  db.exec("PRAGMA journal_mode = WAL");

  const sameSchema = metaValueOf(db, SCHEMA_VERSION_KEY) === String(SCHEMA_VERSION);
  if (!sameSchema || generation !== DATA_GENERATION) {
    db.exec("BEGIN");
    try {
      if (!sameSchema) db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${DATA_GENERATION}`);
      if (!sameSchema) {
        db.prepare(
          `INSERT INTO meta (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        ).run(SCHEMA_VERSION_KEY, String(SCHEMA_VERSION));
      }
      db.exec("COMMIT");
    } catch (cause) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw cause;
    }
  }
  ledger.push(
    `建表与版本设置完成：user_version=${DATA_GENERATION} schema_version=${SCHEMA_VERSION}`,
  );
  appendStoreLog(file, ledger);
  return { db, archived };
}

export class SqliteStore implements Store {
  private readonly db: DatabaseSync;

  readonly archivedDatabase: ArchivedDatabase | undefined;

  private inBatch = false;

  constructor(file: string, log: Log = stderrLog, t: Translator = passThrough) {
    const opened = openSchema(file, log, t);
    this.db = opened.db;
    this.archivedDatabase = opened.archived;
  }

  readonly workspaces: WorkspacesStore = {
    get: (id) => {
      const value = jsonOfRow(
        this.db.prepare("SELECT payload FROM workspaces WHERE id = ?").get(id),
      );
      return value === undefined ? undefined : workspaceRowSchema.parse(value);
    },
    byCwd: (cwd) => {
      const value = jsonOfRow(
        this.db.prepare("SELECT payload FROM workspaces WHERE cwd = ?").get(cwd),
      );
      return value === undefined ? undefined : workspaceRowSchema.parse(value);
    },

    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO workspaces (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },

    list: () => this.workspaceRows("SELECT payload FROM workspaces ORDER BY createdAt DESC, id"),
    delete: (id) => {
      this.db.prepare("DELETE FROM workspaces WHERE id = ?").run(id);
    },
  };

  readonly sessions: SessionsStore = {
    get: (id) => {
      const value = jsonOfRow(this.db.prepare("SELECT payload FROM sessions WHERE id = ?").get(id));
      return value === undefined ? undefined : sessionRowSchema.parse(value);
    },

    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO sessions (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },

    list: () =>
      this.sessionRows(
        `SELECT payload FROM sessions ORDER BY pinned DESC, updatedAt DESC, createdAt DESC`,
      ),
    listByWorkspace: (workspaceId) =>
      this.sessionRows(
        `SELECT payload FROM sessions WHERE workspaceId = ?
         ORDER BY pinned DESC, updatedAt DESC, createdAt DESC`,
        workspaceId,
      ),
    delete: (id) => {
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    },
  };

  readonly sessionTools: SessionToolsStore = {
    get: (sessionId) => {
      const value = jsonOfRow(
        this.db.prepare("SELECT payload FROM session_tools WHERE sessionId = ?").get(sessionId),
      );
      return value === undefined ? undefined : sessionToolsSchema.parse(value);
    },

    put: (sessionId, tools) => {
      this.db
        .prepare(
          `INSERT INTO session_tools (sessionId, payload) VALUES (?, ?)
           ON CONFLICT (sessionId) DO UPDATE SET payload = excluded.payload`,
        )
        .run(sessionId, JSON.stringify(tools));
    },
    delete: (sessionId) => {
      this.db.prepare("DELETE FROM session_tools WHERE sessionId = ?").run(sessionId);
    },
  };

  readonly sessionMessages: SessionMessagesStore = {
    upsert: (sessionId, message) => {
      const id = idOfPayload(message, "消息载荷", sessionId);
      this.db
        .prepare(
          `INSERT INTO session_messages (id, sessionId, seq, payload, searchText)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM session_messages WHERE sessionId = ?), ?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, searchText = excluded.searchText`,
        )
        .run(id, sessionId, sessionId, JSON.stringify(message), searchTextOf(message));
    },
    insertAfter: (sessionId, afterId, messages) => {
      if (messages.length === 0) return;

      const found = this.db
        .prepare("SELECT seq FROM session_messages WHERE id = ? AND sessionId = ?")
        .get(afterId, sessionId)?.seq;
      const last = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM session_messages WHERE sessionId = ?")
        .get(sessionId);
      const at = typeof found === "number" ? found : Number(last?.seq ?? 0);

      this.db
        .prepare("UPDATE session_messages SET seq = seq + ? WHERE sessionId = ? AND seq > ?")
        .run(messages.length, sessionId, at);

      const insert = this.db.prepare(
        `INSERT INTO session_messages (id, sessionId, seq, payload, searchText) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const [index, message] of messages.entries()) {
        const id = idOfPayload(message, "消息载荷", sessionId);
        insert.run(id, sessionId, at + 1 + index, JSON.stringify(message), searchTextOf(message));
      }
    },
    get: (id) =>
      jsonOfRow(this.db.prepare("SELECT payload FROM session_messages WHERE id = ?").get(id)) as
        MessageRow | undefined,
    listBySession: (sessionId, options) => {
      const after = options?.after;
      if (after === undefined) {
        return this.payloadsBySession<MessageRow>("session_messages", sessionId, -1);
      }
      const found = this.db
        .prepare("SELECT seq FROM session_messages WHERE id = ? AND sessionId = ?")
        .get(after, sessionId)?.seq;

      const from = typeof found === "number" ? found : -1;
      return this.payloadsBySession<MessageRow>("session_messages", sessionId, from);
    },

    window: (sessionId, messageId, options) => {
      const at = this.db
        .prepare("SELECT seq FROM session_messages WHERE id = ? AND sessionId = ?")
        .get(messageId, sessionId)?.seq;
      if (typeof at !== "number") return undefined;
      const before = Math.max(0, options?.before ?? 0);
      const after = Math.max(0, options?.after ?? 0);
      return this.db
        .prepare(
          "SELECT payload FROM session_messages WHERE sessionId = ? AND seq BETWEEN ? AND ? ORDER BY seq",
        )
        .all(sessionId, at - before, at + after)
        .map((row) => jsonOf(row) as MessageRow);
    },

    byKey: (sessionId, key) =>
      jsonOfRow(
        this.db
          .prepare(
            `SELECT payload FROM session_messages
             WHERE sessionId = ? AND json_extract(payload, '$.key') = ?
             ORDER BY seq LIMIT 1`,
          )
          .get(sessionId, key),
      ) as MessageRow | undefined,

    reassign: (fromSessionId, toSessionId, options) => {
      const kept = options?.keep ?? [];

      if (kept.length === 0) {
        const result = this.db
          .prepare("UPDATE session_messages SET sessionId = ? WHERE sessionId = ?")
          .run(toSessionId, fromSessionId);
        return Number(result.changes);
      }
      const placeholders = kept.map(() => "?").join(", ");
      const result = this.db
        .prepare(
          `UPDATE session_messages SET sessionId = ? WHERE sessionId = ? AND id NOT IN (${placeholders})`,
        )
        .run(toSessionId, fromSessionId, ...kept);
      return Number(result.changes);
    },

    delete: (id) =>
      Number(this.db.prepare("DELETE FROM session_messages WHERE id = ?").run(id).changes) > 0,
    deleteBySession: (sessionId) => {
      this.db.prepare("DELETE FROM session_messages WHERE sessionId = ?").run(sessionId);
    },
  };

  readonly sessionInbox: SessionInboxStore = {
    insert: (sessionId, entry) => {
      const id = idOfPayload(entry, "收件箱条目", sessionId);
      this.db
        .prepare(
          `INSERT INTO session_inbox (id, sessionId, seq, payload)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM session_inbox WHERE sessionId = ?), ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(id, sessionId, sessionId, JSON.stringify(entry));
    },
    listBySession: (sessionId) =>
      this.payloadsBySession<InboxEntry>("session_inbox", sessionId, -1),
    delete: (id) => {
      this.db.prepare("DELETE FROM session_inbox WHERE id = ?").run(id);
    },
    clear: (sessionId) => {
      const result = this.db
        .prepare("DELETE FROM session_inbox WHERE sessionId = ?")
        .run(sessionId);
      return Number(result.changes);
    },
  };

  readonly notices: NoticesStore = {
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO notices (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    get: (id) => {
      const value = jsonOfRow(this.db.prepare("SELECT payload FROM notices WHERE id = ?").get(id));
      return value === undefined ? undefined : noticeRowSchema.parse(value);
    },
    list: () => this.noticeRows("SELECT payload FROM notices ORDER BY createdAt DESC, id"),
    listBySession: (sessionId) =>
      this.noticeRows(
        "SELECT payload FROM notices WHERE sessionId = ? ORDER BY createdAt DESC, id",
        sessionId,
      ),
    clear: () => {
      return Number(this.db.prepare("DELETE FROM notices").run().changes);
    },
    delete: (id) => {
      this.db.prepare("DELETE FROM notices WHERE id = ?").run(id);
    },
    clearBySession: (sessionId) => {
      return Number(
        this.db.prepare("DELETE FROM notices WHERE sessionId = ?").run(sessionId).changes,
      );
    },
  };
  readonly credentials: CredentialsStore = {
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO credentials (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    get: (id) => {
      const value = jsonOfRow(
        this.db.prepare("SELECT payload FROM credentials WHERE id = ?").get(id),
      );
      return value === undefined ? undefined : credentialRowSchema.parse(value);
    },
    byDigest: (digest) => {
      const value = jsonOfRow(
        this.db.prepare("SELECT payload FROM credentials WHERE digest = ?").get(digest),
      );
      return value === undefined ? undefined : credentialRowSchema.parse(value);
    },
    list: () => this.credentialRows("SELECT payload FROM credentials ORDER BY createdAt DESC, id"),
  };

  readonly search: SearchStore = {
    messages: (keyword, scope, limit) => {
      const useFts = [...keyword].length >= TRIGRAM_MIN_LENGTH;
      const conditions: string[] = [];

      conditions.push("m.hidden = 0");

      const params: string[] = [keyword, keyword];

      if (useFts) {
        conditions.push("session_messages_fts MATCH ?");

        params.push(`"${keyword.replace(/"/g, '""')}"`);
      } else {
        conditions.push("m.searchText LIKE ? ESCAPE '\\'");
        params.push(`%${escapeLike(keyword)}%`);
      }

      if (scope !== undefined && "sessionIds" in scope) {
        if (scope.sessionIds.length === 0) return [];
        conditions.push(`m.sessionId IN (${scope.sessionIds.map(() => "?").join(", ")})`);
        params.push(...scope.sessionIds);
      } else if (scope !== undefined && "sessionId" in scope) {
        conditions.push("m.sessionId = ?");
        params.push(scope.sessionId);
      } else if (scope !== undefined) {
        conditions.push("s.workspaceId = ?");
        params.push(scope.workspaceId);
      }

      const from = useFts
        ? "session_messages_fts JOIN session_messages m ON m.rowid = session_messages_fts.rowid"
        : "messages m";

      return this.db
        .prepare(
          `SELECT m.id AS messageId, m.sessionId AS sessionId,
                  json_extract(s.payload, '$.name') AS sessionName,
                  m.payload AS payload, ${SNIPPET}
             FROM ${from}
             JOIN sessions s ON s.id = m.sessionId
            WHERE ${conditions.join(" AND ")}
            ORDER BY m.createdAt DESC, m.seq DESC
            LIMIT ?`,
        )
        .all(...params, limit)
        .map((row) => ({
          messageId: String(row.messageId),
          sessionId: String(row.sessionId),
          sessionName: String(row.sessionName),
          snippet: String(row.snippet),
          message: jsonOf(row) as AgentNS.Message,
        }));
    },

    sessions: (keyword, workspaceId, limit) => {
      const conditions = ["json_extract(payload, '$.name') LIKE ? ESCAPE '\\'"];
      const params: string[] = [`%${escapeLike(keyword)}%`];

      if (workspaceId !== undefined) {
        conditions.push("workspaceId = ?");
        params.push(workspaceId);
      }

      return this.db
        .prepare(
          `SELECT payload FROM sessions
            WHERE ${conditions.join(" AND ")}
            ORDER BY pinned DESC, createdAt DESC
            LIMIT ?`,
        )
        .all(...params, limit)
        .map((row) => sessionRowSchema.parse(jsonOf(row)));
    },
  };

  readonly assets: AssetsStore = {
    get: (id) => {
      const value = jsonOfRow(this.db.prepare("SELECT payload FROM assets WHERE id = ?").get(id));
      return value === undefined ? undefined : assetRowSchema.parse(value);
    },

    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO assets (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    delete: (id) => {
      this.db.prepare("DELETE FROM asset_files WHERE assetId = ?").run(id);
      this.db.prepare("DELETE FROM assets WHERE id = ?").run(id);
    },
    list: () =>
      this.db
        .prepare("SELECT payload FROM assets ORDER BY createdAt DESC, id")
        .all()
        .map((row) => assetRowSchema.parse(jsonOf(row))),
    putFile: (assetId, endpointId, fileId) => {
      this.db
        .prepare(
          `INSERT INTO asset_files (assetId, endpointId, fileId) VALUES (?, ?, ?)
           ON CONFLICT (assetId, endpointId) DO UPDATE SET fileId = excluded.fileId`,
        )
        .run(assetId, endpointId, fileId);
    },
    fileIdOf: (assetId, endpointId) => {
      const found = this.db
        .prepare("SELECT fileId FROM asset_files WHERE assetId = ? AND endpointId = ?")
        .get(assetId, endpointId)?.fileId;
      return typeof found === "string" ? found : undefined;
    },
  };

  batch<T>(work: () => T): T {
    if (this.inBatch) {
      throw new Error(
        "batch does not nest: an inner rollback would also undo the outer transaction",
      );
    }
    this.db.exec("BEGIN");
    this.inBatch = true;
    let result: T;
    try {
      result = work();
      if (typeof (result as { then?: unknown } | null | undefined)?.then === "function") {
        throw new Error(
          "batch accepts synchronous work only: COMMIT would run before its first await",
        );
      }
    } catch (cause) {
      this.inBatch = false;
      this.db.exec("ROLLBACK");
      throw cause;
    }
    this.db.exec("COMMIT");
    this.inBatch = false;
    return result;
  }

  close(): void {
    this.db.close();
  }

  private workspaceRows(sql: string, ...bind: string[]): WorkspaceRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => workspaceRowSchema.parse(jsonOf(row)));
  }

  private sessionRows(sql: string, ...bind: string[]): SessionRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => sessionRowSchema.parse(jsonOf(row)));
  }

  private plainRows<T>(sql: string, ...bind: string[]): T[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => jsonOf(row) as T);
  }

  private noticeRows(sql: string, ...bind: string[]): NoticeRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => noticeRowSchema.parse(jsonOf(row)));
  }

  private credentialRows(sql: string, ...bind: string[]): CredentialRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => credentialRowSchema.parse(jsonOf(row)));
  }

  private payloadsBySession<T>(
    table: "session_messages" | "session_inbox",
    sessionId: string,
    afterSeq: number,
  ): T[] {
    return this.db
      .prepare(`SELECT payload FROM ${table} WHERE sessionId = ? AND seq > ? ORDER BY seq`)
      .all(sessionId, afterSeq)
      .map((row) => jsonOf(row) as T);
  }
}
