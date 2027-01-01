import { PERFORMANCE_INDEXES_SQL, SCHEDULES_TABLE_SQL } from "./migrate.js";

export const SCHEMA_VERSION = 11;

export const SCHEMA_VERSION_KEY = "schema_version";

export const SCHEMA = `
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
