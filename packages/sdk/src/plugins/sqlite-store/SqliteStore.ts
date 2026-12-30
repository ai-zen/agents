import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import type { AgentNS } from "@ai-zen/agents-core";

import {
  migrateSchema,
  MIGRATABLE_SCHEMA_VERSIONS,
  PERFORMANCE_INDEXES_SQL,
  SCHEDULES_TABLE_SQL,
} from "./migrate.js";

import { stderrLog, type Log } from "../../app/ports.js";
import { DATA_GENERATION } from "../../app/generation.js";
import { migratingMarkerFile } from "../../app/paths.js";
import { assetRowSchema } from "../asset/records.js";
import { credentialRowSchema, type CredentialRow } from "../credentials/records.js";
import { noticeRowSchema, type NoticeRow } from "../notice/records.js";
import { scheduleRowSchema, type ScheduleRow } from "../schedules/records.js";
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
  SchedulesStore,
  SearchStore,
  SessionsStore,
  SessionToolsStore,
  Store,
  WorkspacesStore,
} from "../../store/Store.js";

const IN_MEMORY = ":memory:";

const SCHEMA_VERSION = 11;

const SCHEMA_VERSION_KEY = "schema_version";

const DATABASE_SUFFIXES = ["", "-wal", "-shm"] as const;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS workspaces (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    cwd       TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.cwd')) STORED,
    created_at INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.created_at')) STORED
  );
  CREATE UNIQUE INDEX IF NOT EXISTS workspaces_cwd ON workspaces (cwd);

  CREATE TABLE IF NOT EXISTS sessions (
    id          TEXT    PRIMARY KEY,
    payload     TEXT    NOT NULL,
    workspace_id TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.workspace_id')) STORED REFERENCES workspaces (id) ON DELETE CASCADE,
    pinned      INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.pinned')) STORED,
    updated_at   INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.updated_at')) STORED,
    created_at   INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.created_at')) STORED
  );

  CREATE TABLE IF NOT EXISTS session_tools (
    session_id TEXT PRIMARY KEY,
    payload   TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS session_messages (
    id         TEXT    PRIMARY KEY,
    session_id  TEXT    NOT NULL,
    seq        INTEGER NOT NULL,
    payload    TEXT    NOT NULL,
    searchText TEXT    NOT NULL DEFAULT '',
    hidden     INTEGER GENERATED ALWAYS AS (COALESCE(json_extract(payload, '$.hidden'), 0)) STORED,
    created_at  INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.created_at')) STORED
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
    session_id TEXT    NOT NULL,
    seq       INTEGER NOT NULL,
    payload   TEXT    NOT NULL,
    priority  TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.priority')) STORED
  );

  CREATE TABLE IF NOT EXISTS assets (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    sha256    TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.sha256')) STORED,
    created_at INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.created_at')) STORED
  );
  CREATE UNIQUE INDEX IF NOT EXISTS assets_sha256 ON assets (sha256);

  CREATE TABLE IF NOT EXISTS asset_files (
    asset_id    TEXT NOT NULL,
    endpoint_id TEXT NOT NULL,
    fileId     TEXT NOT NULL,
    PRIMARY KEY (asset_id, endpoint_id)
  );

  CREATE TABLE IF NOT EXISTS notices (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    session_id TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.session_id')) STORED,
    created_at INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.created_at')) STORED
  );
  CREATE INDEX IF NOT EXISTS notices_order ON notices (created_at DESC, id);
  CREATE INDEX IF NOT EXISTS notices_session ON notices (session_id, created_at DESC, id);

  ${PERFORMANCE_INDEXES_SQL}

  ${SCHEDULES_TABLE_SQL}

  CREATE TABLE IF NOT EXISTS credentials (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    digest    TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.digest')) STORED,
    created_at INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.created_at')) STORED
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

function idOfPayload(payload: unknown, what: string, session_id: string): string {
  const id = (payload as { id?: unknown } | null | undefined)?.id;
  if (typeof id !== "string") {
    throw new Error(`${what} has no string id, and the SQLite store indexes by id: ${session_id}`);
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

function noteMigrating(file: string, from: number, to: number): string {
  const marker = migratingMarkerFile(file);
  try {
    writeFileSync(marker, JSON.stringify({ pid: process.pid, from, to }), "utf8");
  } catch {}
  return marker;
}

function clearMigrating(marker: string): void {
  try {
    rmSync(marker, { force: true });
  } catch {}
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
    if (MIGRATABLE_SCHEMA_VERSIONS.includes(reading.version)) {
      const marker = noteMigrating(file, reading.version, SCHEMA_VERSION);
      try {
        const report = migrateSchema(db, SCHEMA, reading.version, SCHEMA_VERSION);
        const counts = Object.entries(report.tables)
          .map(([table, count]) => `${table}=${count}`)
          .join(" / ");
        ledger.push(
          `从 schema_version=${reading.version} 迁移到 ${SCHEMA_VERSION} 完成：${counts}`,
        );
      } catch (cause) {
        const why = describeCause(cause);
        ledger.push(
          `从 schema_version=${reading.version} 迁移到 ${SCHEMA_VERSION} 失败：${why}——归档旧库并创建空库`,
        );
        try {
          db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        } catch {}
        try {
          db.close();
        } catch {}
        const kept = archiveDatabase(file);
        archived = { file, archived: kept };
        log.warn(
          t(
            "无法迁移「{file}」中的旧数据库（schema_version {version} → {wanted}）：{why}；已将其归档为「{archived}」，并新建了一个空库",
            {
              file,
              version: reading.version,
              wanted: SCHEMA_VERSION,
              why,
              archived: kept,
            },
          ),
        );
        db = new DatabaseSync(file);
      } finally {
        clearMigrating(marker);
      }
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
  db.exec("PRAGMA synchronous = NORMAL");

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

    list: () => this.workspaceRows("SELECT payload FROM workspaces ORDER BY created_at DESC, id"),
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
        `SELECT payload FROM sessions ORDER BY pinned DESC, updated_at DESC, created_at DESC`,
      ),
    listByWorkspace: (workspace_id) =>
      this.sessionRows(
        `SELECT payload FROM sessions WHERE workspace_id = ?
         ORDER BY pinned DESC, updated_at DESC, created_at DESC`,
        workspace_id,
      ),
    delete: (id) => {
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    },
  };

  readonly sessionTools: SessionToolsStore = {
    get: (session_id) => {
      const value = jsonOfRow(
        this.db.prepare("SELECT payload FROM session_tools WHERE session_id = ?").get(session_id),
      );
      return value === undefined ? undefined : sessionToolsSchema.parse(value);
    },

    put: (session_id, tools) => {
      this.db
        .prepare(
          `INSERT INTO session_tools (session_id, payload) VALUES (?, ?)
           ON CONFLICT (session_id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(session_id, JSON.stringify(tools));
    },
    delete: (session_id) => {
      this.db.prepare("DELETE FROM session_tools WHERE session_id = ?").run(session_id);
    },
  };

  readonly sessionMessages: SessionMessagesStore = {
    upsert: (session_id, message) => {
      const id = idOfPayload(message, "消息载荷", session_id);
      this.db
        .prepare(
          `INSERT INTO session_messages (id, session_id, seq, payload, searchText)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM session_messages WHERE session_id = ?), ?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, searchText = excluded.searchText`,
        )
        .run(id, session_id, session_id, JSON.stringify(message), searchTextOf(message));
    },
    insertAfter: (session_id, afterId, messages) => {
      if (messages.length === 0) return;

      const found = this.db
        .prepare("SELECT seq FROM session_messages WHERE id = ? AND session_id = ?")
        .get(afterId, session_id)?.seq;
      const last = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM session_messages WHERE session_id = ?")
        .get(session_id);
      const at = typeof found === "number" ? found : Number(last?.seq ?? 0);

      this.db
        .prepare("UPDATE session_messages SET seq = seq + ? WHERE session_id = ? AND seq > ?")
        .run(messages.length, session_id, at);

      const insert = this.db.prepare(
        `INSERT INTO session_messages (id, session_id, seq, payload, searchText) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const [index, message] of messages.entries()) {
        const id = idOfPayload(message, "消息载荷", session_id);
        insert.run(id, session_id, at + 1 + index, JSON.stringify(message), searchTextOf(message));
      }
    },
    get: (id) =>
      jsonOfRow(this.db.prepare("SELECT payload FROM session_messages WHERE id = ?").get(id)) as
        MessageRow | undefined,
    listBySession: (session_id, options) => {
      const after = options?.after;
      if (after === undefined) {
        return this.payloadsBySession<MessageRow>("session_messages", session_id, -1);
      }
      const found = this.db
        .prepare("SELECT seq FROM session_messages WHERE id = ? AND session_id = ?")
        .get(after, session_id)?.seq;

      const from = typeof found === "number" ? found : -1;
      return this.payloadsBySession<MessageRow>("session_messages", session_id, from);
    },

    window: (session_id, message_id, options) => {
      const at = this.db
        .prepare("SELECT seq FROM session_messages WHERE id = ? AND session_id = ?")
        .get(message_id, session_id)?.seq;
      if (typeof at !== "number") return undefined;
      const before = Math.max(0, options?.before ?? 0);
      const after = Math.max(0, options?.after ?? 0);
      return this.db
        .prepare(
          "SELECT payload FROM session_messages WHERE session_id = ? AND seq BETWEEN ? AND ? ORDER BY seq",
        )
        .all(session_id, at - before, at + after)
        .map((row) => jsonOf(row) as MessageRow);
    },

    byKey: (session_id, key) =>
      jsonOfRow(
        this.db
          .prepare(
            `SELECT payload FROM session_messages
             WHERE session_id = ? AND json_extract(payload, '$.key') = ?
             ORDER BY seq LIMIT 1`,
          )
          .get(session_id, key),
      ) as MessageRow | undefined,

    reassign: (from_session_id, to_session_id, options) => {
      const kept = options?.keep ?? [];

      if (kept.length === 0) {
        const result = this.db
          .prepare("UPDATE session_messages SET session_id = ? WHERE session_id = ?")
          .run(to_session_id, from_session_id);
        return Number(result.changes);
      }
      const placeholders = kept.map(() => "?").join(", ");
      const result = this.db
        .prepare(
          `UPDATE session_messages SET session_id = ? WHERE session_id = ? AND id NOT IN (${placeholders})`,
        )
        .run(to_session_id, from_session_id, ...kept);
      return Number(result.changes);
    },

    delete: (id) =>
      Number(this.db.prepare("DELETE FROM session_messages WHERE id = ?").run(id).changes) > 0,
    deleteBySession: (session_id) => {
      this.db.prepare("DELETE FROM session_messages WHERE session_id = ?").run(session_id);
    },
  };

  readonly sessionInbox: SessionInboxStore = {
    insert: (session_id, entry) => {
      const id = idOfPayload(entry, "收件箱条目", session_id);
      this.db
        .prepare(
          `INSERT INTO session_inbox (id, session_id, seq, payload)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM session_inbox WHERE session_id = ?), ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(id, session_id, session_id, JSON.stringify(entry));
    },
    listBySession: (session_id) =>
      this.payloadsBySession<InboxEntry>("session_inbox", session_id, -1),
    delete: (id) => {
      this.db.prepare("DELETE FROM session_inbox WHERE id = ?").run(id);
    },
    clear: (session_id) => {
      const result = this.db
        .prepare("DELETE FROM session_inbox WHERE session_id = ?")
        .run(session_id);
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
    list: () => this.noticeRows("SELECT payload FROM notices ORDER BY created_at DESC, id"),
    listBySession: (session_id) =>
      this.noticeRows(
        "SELECT payload FROM notices WHERE session_id = ? ORDER BY created_at DESC, id",
        session_id,
      ),
    clear: () => {
      return Number(this.db.prepare("DELETE FROM notices").run().changes);
    },
    delete: (id) => {
      this.db.prepare("DELETE FROM notices WHERE id = ?").run(id);
    },
    clearBySession: (session_id) => {
      return Number(
        this.db.prepare("DELETE FROM notices WHERE session_id = ?").run(session_id).changes,
      );
    },
  };
  readonly schedules: SchedulesStore = {
    get: (id) => {
      const value = jsonOfRow(
        this.db.prepare("SELECT payload FROM schedules WHERE id = ?").get(id),
      );
      return value === undefined ? undefined : scheduleRowSchema.parse(value);
    },
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO schedules (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    list: () => this.scheduleRows("SELECT payload FROM schedules ORDER BY created_at, id"),
    delete: (id) =>
      Number(this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id).changes) > 0,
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
    list: () => this.credentialRows("SELECT payload FROM credentials ORDER BY created_at DESC, id"),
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

      if (scope !== undefined && "session_ids" in scope) {
        if (scope.session_ids.length === 0) return [];
        conditions.push(`m.session_id IN (${scope.session_ids.map(() => "?").join(", ")})`);
        params.push(...scope.session_ids);
      } else if (scope !== undefined && "session_id" in scope) {
        conditions.push("m.session_id = ?");
        params.push(scope.session_id);
      } else if (scope !== undefined) {
        conditions.push("s.workspace_id = ?");
        params.push(scope.workspace_id);
      }

      const from = useFts
        ? "session_messages_fts JOIN session_messages m ON m.rowid = session_messages_fts.rowid"
        : "messages m";

      return this.db
        .prepare(
          `SELECT m.id AS message_id, m.session_id AS session_id,
                  json_extract(s.payload, '$.name') AS session_name,
                  m.payload AS payload, ${SNIPPET}
             FROM ${from}
             JOIN sessions s ON s.id = m.session_id
            WHERE ${conditions.join(" AND ")}
            ORDER BY m.created_at DESC, m.seq DESC
            LIMIT ?`,
        )
        .all(...params, limit)
        .map((row) => ({
          message_id: String(row.message_id),
          session_id: String(row.session_id),
          session_name: String(row.session_name),
          snippet: String(row.snippet),
          message: jsonOf(row) as AgentNS.Message,
        }));
    },

    sessions: (keyword, workspace_id, limit) => {
      const conditions = ["json_extract(payload, '$.name') LIKE ? ESCAPE '\\'"];
      const params: string[] = [`%${escapeLike(keyword)}%`];

      if (workspace_id !== undefined) {
        conditions.push("workspace_id = ?");
        params.push(workspace_id);
      }

      return this.db
        .prepare(
          `SELECT payload FROM sessions
            WHERE ${conditions.join(" AND ")}
            ORDER BY pinned DESC, created_at DESC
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
      this.db.prepare("DELETE FROM asset_files WHERE asset_id = ?").run(id);
      this.db.prepare("DELETE FROM assets WHERE id = ?").run(id);
    },
    list: () =>
      this.db
        .prepare("SELECT payload FROM assets ORDER BY created_at DESC, id")
        .all()
        .map((row) => assetRowSchema.parse(jsonOf(row))),
    putFile: (asset_id, endpoint_id, fileId) => {
      this.db
        .prepare(
          `INSERT INTO asset_files (asset_id, endpoint_id, fileId) VALUES (?, ?, ?)
           ON CONFLICT (asset_id, endpoint_id) DO UPDATE SET fileId = excluded.fileId`,
        )
        .run(asset_id, endpoint_id, fileId);
    },
    fileIdOf: (asset_id, endpoint_id) => {
      const found = this.db
        .prepare("SELECT fileId FROM asset_files WHERE asset_id = ? AND endpoint_id = ?")
        .get(asset_id, endpoint_id)?.fileId;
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

  private scheduleRows(sql: string, ...bind: string[]): ScheduleRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => scheduleRowSchema.parse(jsonOf(row)));
  }

  private credentialRows(sql: string, ...bind: string[]): CredentialRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => credentialRowSchema.parse(jsonOf(row)));
  }

  private payloadsBySession<T>(
    table: "session_messages" | "session_inbox",
    session_id: string,
    afterSeq: number,
  ): T[] {
    return this.db
      .prepare(`SELECT payload FROM ${table} WHERE session_id = ? AND seq > ? ORDER BY seq`)
      .all(session_id, afterSeq)
      .map((row) => jsonOf(row) as T);
  }
}
