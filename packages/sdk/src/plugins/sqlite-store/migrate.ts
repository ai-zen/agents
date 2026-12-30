import type { DatabaseSync } from "node:sqlite";

import {
  ASSET_LEGACY_KEYS,
  CREDENTIAL_LEGACY_KEYS,
  INBOX_LEGACY_KEYS,
  MESSAGE_LEGACY_KEYS,
  migrateMessageContent,
  NOTICE_LEGACY_KEYS,
  renameLegacyKeys,
  SESSION_HANDOFF_EXT_LEGACY_KEYS,
  SESSION_LEGACY_KEYS,
  WORKSPACE_LEGACY_KEYS,
  isRecord,
  type MigratedRecord,
} from "../../app/legacy.js";

export const MIGRATABLE_SCHEMA_VERSIONS: readonly number[] = [7, 8, 9, 10];

export const PERFORMANCE_INDEXES_SQL = `
  CREATE INDEX IF NOT EXISTS sessions_workspace ON sessions (workspace_id);
  CREATE INDEX IF NOT EXISTS session_messages_session_seq ON session_messages (session_id, seq);
  CREATE INDEX IF NOT EXISTS session_inbox_session_seq ON session_inbox (session_id, seq);
`;

export const SCHEDULES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS schedules (
    id          TEXT PRIMARY KEY,
    payload     TEXT    NOT NULL,
    enabled     INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.enabled')) STORED,
    next_run_at INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.next_run_at')) STORED,
    created_at  INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.created_at')) STORED
  );
  CREATE INDEX IF NOT EXISTS schedules_next_run ON schedules (next_run_at);
`;

const LEGACY_TABLES = [
  "workspaces",
  "sessions",
  "session_tools",
  "session_messages",
  "session_inbox",
  "assets",
  "asset_files",
  "notices",
  "credentials",
  "meta",
] as const;

const LEGACY_TABLE_SUFFIX = "__schema7";

const LEGACY_TRIGGERS = [
  "session_messages_fts_after_insert",
  "session_messages_fts_after_delete",
  "session_messages_fts_after_update",
] as const;

const LEGACY_INDEXES = [
  "workspaces_cwd",
  "assets_sha256",
  "notices_order",
  "notices_session",
  "credentials_digest",
] as const;

export type LegacyPayloadMigration = (payload: Readonly<Record<string, unknown>>) => MigratedRecord;

export interface SchemaMigrationReport {
  readonly tables: Readonly<Record<string, number>>;
}

function migrateSessionPayload(payload: Readonly<Record<string, unknown>>): MigratedRecord {
  const top = renameLegacyKeys(payload, SESSION_LEGACY_KEYS);
  let value = top.value;
  let changed = top.changed;

  if (isRecord(value.ext) && isRecord(value.ext.handoff)) {
    const handoff = renameLegacyKeys(value.ext.handoff, SESSION_HANDOFF_EXT_LEGACY_KEYS);
    if (handoff.changed) {
      value = { ...value, ext: { ...value.ext, handoff: handoff.value } };
      changed = true;
    }
  }

  return { value, changed };
}

function migrateMessagePayload(payload: Readonly<Record<string, unknown>>): MigratedRecord {
  const top = renameLegacyKeys(payload, MESSAGE_LEGACY_KEYS);
  const content = migrateMessageContent(top.value.content);
  if (!content.changed) return top;
  return { value: { ...top.value, content: content.value }, changed: true };
}

function migrateInboxPayload(payload: Readonly<Record<string, unknown>>): MigratedRecord {
  const top = renameLegacyKeys(payload, INBOX_LEGACY_KEYS);
  const content = migrateMessageContent(top.value.content);
  if (!content.changed) return top;
  return { value: { ...top.value, content: content.value }, changed: true };
}

function payloadTextOf(text: string, where: string): Record<string, unknown> {
  const parsed = JSON.parse(text) as unknown;
  if (!isRecord(parsed)) throw new Error(`${where} 的 payload 不是 JSON 对象`);
  return parsed;
}

function migratedPayloadText(
  text: unknown,
  where: string,
  migrate: LegacyPayloadMigration,
): string {
  if (typeof text !== "string") throw new Error(`${where} 的 payload 不是字符串`);
  const payload = payloadTextOf(text, where);
  const migrated = migrate(payload);
  return migrated.changed ? JSON.stringify(migrated.value) : text;
}

function legacyNameOf(table: string): string {
  return `${table}${LEGACY_TABLE_SUFFIX}`;
}

function tableNames(db: DatabaseSync): Set<string> {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  return new Set(rows.map((row) => String(row.name)));
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

function changedRowsOf(result: { readonly changes?: number | bigint }): number {
  return Number(result.changes ?? 0);
}

function copyPayloadTable(
  db: DatabaseSync,
  table: string,
  migrate: LegacyPayloadMigration,
): number {
  const old = legacyNameOf(table);
  if (!tableExists(db, old)) return 0;

  const select = db.prepare(`SELECT id, payload FROM "${old}" ORDER BY rowid`);
  const insert = db.prepare(`INSERT INTO "${table}" (id, payload) VALUES (?, ?)`);
  let count = 0;
  for (const row of select.iterate()) {
    const id = String(row.id);
    const payload = migratedPayloadText(row.payload, `${old}[${id}]`, migrate);
    insert.run(id, payload);
    count += 1;
  }
  return count;
}

function copySessionMessages(db: DatabaseSync): number {
  const old = legacyNameOf("session_messages");
  if (!tableExists(db, old)) return 0;

  const select = db.prepare(
    `SELECT id, sessionId, seq, payload, searchText FROM "${old}" ORDER BY rowid`,
  );
  const insert = db.prepare(
    `INSERT INTO session_messages (id, session_id, seq, payload, searchText) VALUES (?, ?, ?, ?, ?)`,
  );
  let count = 0;
  for (const row of select.iterate()) {
    const id = String(row.id);
    const payload = migratedPayloadText(row.payload, `${old}[${id}]`, migrateMessagePayload);
    insert.run(id, String(row.sessionId), row.seq, payload, String(row.searchText ?? ""));
    count += 1;
  }
  return count;
}

function copySessionInbox(db: DatabaseSync): number {
  const old = legacyNameOf("session_inbox");
  if (!tableExists(db, old)) return 0;

  const select = db.prepare(`SELECT id, sessionId, seq, payload FROM "${old}" ORDER BY rowid`);
  const insert = db.prepare(
    `INSERT INTO session_inbox (id, session_id, seq, payload) VALUES (?, ?, ?, ?)`,
  );
  let count = 0;
  for (const row of select.iterate()) {
    const id = String(row.id);
    const payload = migratedPayloadText(row.payload, `${old}[${id}]`, migrateInboxPayload);
    insert.run(id, String(row.sessionId), row.seq, payload);
    count += 1;
  }
  return count;
}

export function migrateSchema(
  db: DatabaseSync,
  schema: string,
  fromVersion: number,
  targetVersion: number,
): SchemaMigrationReport {
  const tables: Record<string, number> = {};
  let version = fromVersion;
  if (version === 7) {
    Object.assign(tables, migrateSchema7To8(db, schema, 8).tables);
    version = 8;
  }
  if (version === 8) {
    tables.sessions = migrateSchema8To9(db, 9);
    version = 9;
  }
  if (version === 9) {
    tables.schedules = migrateSchema9To10(db, 10);
    version = 10;
  }
  if (version === 10 && targetVersion === 11) {
    migrateSchema10To11(db, targetVersion);
    version = 11;
  }
  if (version !== targetVersion) {
    throw new Error(`没有从 schema_version ${fromVersion} 到 ${targetVersion} 的迁移`);
  }
  return { tables };
}

function migrateSchema10To11(db: DatabaseSync, targetVersion: number): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(PERFORMANCE_INDEXES_SQL);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(targetVersion));
    db.exec("COMMIT");
  } catch (cause) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw cause;
  }
}

function migrateSchema9To10(db: DatabaseSync, targetVersion: number): number {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(SCHEDULES_TABLE_SQL);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(targetVersion));
    db.exec("COMMIT");
    return 0;
  } catch (cause) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw cause;
  }
}

function migrateSchema8To9(db: DatabaseSync, targetVersion: number): number {
  db.exec("BEGIN IMMEDIATE");
  try {
    const rows = db.prepare("SELECT id, payload FROM sessions ORDER BY rowid").all();
    const update = db.prepare("UPDATE sessions SET payload = ? WHERE id = ?");
    let count = 0;
    for (const row of rows) {
      const id = String(row.id);
      const payload = payloadTextOf(String(row.payload), `sessions[${id}]`);
      if (!isRecord(payload.ext) || !isRecord(payload.ext.handoff)) continue;
      const handoff = payload.ext.handoff;
      const flag = handoff.auto_handoff;
      if (typeof flag !== "boolean") continue;
      const mode = autoHandoffModeOf(flag, payload);
      update.run(
        JSON.stringify({
          ...payload,
          ext: { ...payload.ext, handoff: { ...handoff, auto_handoff: mode } },
        }),
        id,
      );
      count += 1;
    }
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(targetVersion));
    db.exec("COMMIT");
    return count;
  } catch (cause) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw cause;
  }
}

function autoHandoffModeOf(flag: boolean, payload: Readonly<Record<string, unknown>>): string {
  if (payload.archived_at !== undefined && payload.archived_at !== null) return "off";
  const child = payload.lineage !== null && payload.lineage !== undefined;
  if (flag === child) return child ? "smart" : "off";
  return flag ? "on" : "off";
}

export function migrateSchema7To8(
  db: DatabaseSync,
  schema: string,
  targetVersion: number,
): SchemaMigrationReport {
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const trigger of LEGACY_TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS "${trigger}"`);
    db.exec("DROP TABLE IF EXISTS session_messages_fts");
    for (const index of LEGACY_INDEXES) db.exec(`DROP INDEX IF EXISTS "${index}"`);

    const existing = tableNames(db);
    const moved: string[] = [];
    for (const table of LEGACY_TABLES) {
      if (!existing.has(table)) continue;
      db.exec(`ALTER TABLE "${table}" RENAME TO "${legacyNameOf(table)}"`);
      moved.push(table);
    }

    db.exec(schema);

    const tables: Record<string, number> = {};
    tables.workspaces = copyPayloadTable(db, "workspaces", (payload) =>
      renameLegacyKeys(payload, WORKSPACE_LEGACY_KEYS),
    );
    tables.sessions = copyPayloadTable(db, "sessions", migrateSessionPayload);
    tables.session_tools = copySessionTools(db);
    tables.session_messages = copySessionMessages(db);
    tables.session_inbox = copySessionInbox(db);
    tables.assets = copyPayloadTable(db, "assets", (payload) =>
      renameLegacyKeys(payload, ASSET_LEGACY_KEYS),
    );
    tables.asset_files = copyAssetFiles(db);
    tables.notices = copyPayloadTable(db, "notices", (payload) =>
      renameLegacyKeys(payload, NOTICE_LEGACY_KEYS),
    );
    tables.credentials = copyPayloadTable(db, "credentials", (payload) =>
      renameLegacyKeys(payload, CREDENTIAL_LEGACY_KEYS),
    );
    tables.meta = copyMeta(db);

    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(targetVersion));

    for (const table of moved) db.exec(`DROP TABLE "${legacyNameOf(table)}"`);

    db.exec("COMMIT");
    return { tables };
  } catch (cause) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw cause;
  }
}

function copySessionTools(db: DatabaseSync): number {
  const old = legacyNameOf("session_tools");
  if (!tableExists(db, old)) return 0;
  const result = db
    .prepare(
      `INSERT INTO session_tools (session_id, payload)
       SELECT sessionId, payload FROM "${old}" ORDER BY rowid`,
    )
    .run();
  return changedRowsOf(result);
}

function copyAssetFiles(db: DatabaseSync): number {
  const old = legacyNameOf("asset_files");
  if (!tableExists(db, old)) return 0;
  const result = db
    .prepare(
      `INSERT INTO asset_files (asset_id, endpoint_id, fileId)
       SELECT assetId, endpointId, fileId FROM "${old}" ORDER BY rowid`,
    )
    .run();
  return changedRowsOf(result);
}

function copyMeta(db: DatabaseSync): number {
  const old = legacyNameOf("meta");
  if (!tableExists(db, old)) return 0;
  const result = db
    .prepare(`INSERT INTO meta (key, value) SELECT key, value FROM "${old}" ORDER BY rowid`)
    .run();
  return changedRowsOf(result);
}
