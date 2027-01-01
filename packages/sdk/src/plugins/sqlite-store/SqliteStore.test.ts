import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "./SqliteStore.js";

const WORKSPACE = {
  id: "ws-one",
  cwd: "/tmp/store-archive-project",
  name: "这一段会话的项目",
  created_at: 1_700_000_000_000,
};

const SESSION = {
  id: "s-one",
  workspace_id: WORKSPACE.id,
  name: "那一段会话",
  name_source: "user" as const,
  pinned: false,
  agent_id: "default",
  model_id: null,
  reasoning_level: null,
  lineage: null,
  created_at: 1_700_000_000_100,
  updated_at: 1_700_000_000_900,
  ext: {},
};

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agents-store-archive-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function userVersionOf(file: string): number {
  const db = new DatabaseSync(file);
  try {
    return Number(db.prepare("PRAGMA user_version").get()?.user_version);
  } finally {
    db.close();
  }
}

function setSchemaVersion(file: string, version: number): void {
  const db = new DatabaseSync(file);
  try {
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(version));
  } finally {
    db.close();
  }
}

function setUserVersion(file: string, version: number): void {
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA user_version = ${version}`);
  } finally {
    db.close();
  }
}

function archivesIn(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.includes(".bak-"));
}

async function writeStore(dir: string): Promise<string> {
  const file = join(dir, "ai-zen.db");
  const store = await SqliteStore.open(file);
  await store.workspaces.put(WORKSPACE);
  await store.sessions.put(SESSION);
  await store.close();
  return file;
}

describe("sqlite 那一份：版本号对不上时怎么处置", () => {
  it("形状版本不是这一版的库：盘上那份改名留档，残骸里那一段会话还在，新库是空的", async () => {
    const dir = tempDir();
    const file = await writeStore(dir);
    setSchemaVersion(file, 999);

    const store = await SqliteStore.open(file);
    try {
      expect(store.archivedDatabase).toBeDefined();
      expect(store.archivedDatabase?.file).toBe(file);
      expect(store.archivedDatabase?.archived).toContain(".bak-");

      expect(await store.sessions.list()).toEqual([]);
      expect(await store.workspaces.list()).toEqual([]);

      expect(userVersionOf(file)).toBe(2);
    } finally {
      await store.close();
    }

    const kept = store.archivedDatabase?.archived as string;
    expect(archivesIn(dir)).toHaveLength(1);
    const db = new DatabaseSync(kept);
    try {
      expect(
        Number(
          (
            db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
              { value?: unknown } | undefined
          )?.value,
        ),
      ).toBe(999);
      expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()?.n).toBe(1);
      expect(Number(db.prepare("SELECT COUNT(*) AS n FROM workspaces").get()?.n)).toBe(1);
    } finally {
      db.close();
    }
  });

  it("另一代的库（`user_version` 既不是 0 也不是 2）：拒开并说清，那份库一个字节没动、也不留档", async () => {
    const dir = tempDir();
    const file = await writeStore(dir);
    setUserVersion(file, 1);
    const before = readFileSync(file);
    const mtimeBefore = statSync(file).mtimeMs;

    await expect(SqliteStore.open(file)).rejects.toThrowError(/is not this version's/);
    await expect(SqliteStore.open(file)).rejects.toThrowError(/user_version is 1/);

    expect(archivesIn(dir)).toEqual([]);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(statSync(file).mtimeMs).toBe(mtimeBefore);
    expect(userVersionOf(file)).toBe(1);
  });

  it("不是 sqlite 的文件：拒开，一个字节不动、不留档（读不出版本就不动它）", async () => {
    const dir = tempDir();
    const file = join(dir, "ai-zen.db");
    const garbage = "这不是一份库，是别的东西写进来的";
    writeFileSync(file, garbage, "utf8");

    await expect(SqliteStore.open(file)).rejects.toThrowError(
      /Could not read the schema version of/,
    );

    expect(archivesIn(dir)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(garbage);
  });

  it("meta 表不在 / 那里不是个数字：也拒开，不当归档处理", async () => {
    for (const breakIt of [
      (file: string) => {
        const db = new DatabaseSync(file);
        try {
          db.exec("DROP TABLE meta");
        } finally {
          db.close();
        }
      },
      (file: string) => {
        const db = new DatabaseSync(file);
        try {
          db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("看山不是山");
        } finally {
          db.close();
        }
      },
    ]) {
      const dir = tempDir();
      const file = await writeStore(dir);
      breakIt(file);
      const before = readFileSync(file);

      await expect(SqliteStore.open(file)).rejects.toThrowError(
        /Could not read the schema version of/,
      );
      expect(archivesIn(dir)).toEqual([]);
      expect(readFileSync(file).equals(before)).toBe(true);
    }
  });

  it("开库流水落盘：一致 / 归档 / 拒开 三档各有一句，且带着当时读到的版本号", async () => {
    const dir = tempDir();
    const file = await writeStore(dir);
    const logFile = join(dir, "logs", "store.log");

    const same = await SqliteStore.open(file);
    await same.close();
    let text = readFileSync(logFile, "utf8");
    expect(text).toContain("schema_version=11 (this version wants 11)");
    expect(text).toContain("same version, using it as is");

    setSchemaVersion(file, 999);
    const archived = await SqliteStore.open(file);
    const kept = archived.archivedDatabase?.archived as string;
    await archived.close();
    text = readFileSync(logFile, "utf8");
    expect(text).toContain("schema_version=999 (this version wants 11)");
    expect(text).toContain(`archived as ${kept}`);

    const db = new DatabaseSync(file);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("不是数字");
    db.close();
    await expect(SqliteStore.open(file)).rejects.toThrowError(
      /Could not read the schema version of/,
    );
    text = readFileSync(logFile, "utf8");
    expect(text).toContain("could not read schema_version (");
    expect(text).toContain("refusing to open: not archived, not recreated");
  });

  it("盘上没有库时也记一句（新建 / 0 字节）：那一趟本来就没历史可留", async () => {
    const dir = tempDir();
    const file = join(dir, "ai-zen.db");
    const store = await SqliteStore.open(file);
    await store.close();
    expect(readFileSync(join(dir, "logs", "store.log"), "utf8")).toContain(
      "no old database on disk (file missing or 0 bytes): creating it at the current version",
    );
  });

  it("0 字节的库：没有历史可留，不留档也不多出残骸，直接起一份空的", async () => {
    const dir = tempDir();
    const file = join(dir, "ai-zen.db");
    writeFileSync(file, "", "utf8");
    expect(statSync(file).size).toBe(0);

    const store = await SqliteStore.open(file);
    try {
      expect(store.archivedDatabase).toBeUndefined();
      expect(await store.sessions.list()).toEqual([]);
    } finally {
      await store.close();
    }

    expect(archivesIn(dir)).toEqual([]);
  });

  it("同一份库开两次：版本一致这条路一步不走，目录里一份残骸都不多出来，会话照旧在", async () => {
    const dir = tempDir();
    const file = await writeStore(dir);

    for (let round = 0; round < 2; round += 1) {
      const store = await SqliteStore.open(file);
      try {
        expect(store.archivedDatabase).toBeUndefined();
        expect((await store.sessions.list()).map((row) => row.id)).toEqual([SESSION.id]);
      } finally {
        await store.close();
      }
    }

    expect(archivesIn(dir)).toEqual([]);
  });
});

const LEGACY_SCHEMA_7 = `
  CREATE TABLE workspaces (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    cwd       TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.cwd')) STORED,
    createdAt INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );
  CREATE UNIQUE INDEX workspaces_cwd ON workspaces (cwd);

  CREATE TABLE sessions (
    id          TEXT    PRIMARY KEY,
    payload     TEXT    NOT NULL,
    workspaceId TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.workspaceId')) STORED REFERENCES workspaces (id) ON DELETE CASCADE,
    pinned      INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.pinned')) STORED,
    updatedAt   INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.updatedAt')) STORED,
    createdAt   INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );

  CREATE TABLE session_tools (
    sessionId TEXT PRIMARY KEY,
    payload   TEXT NOT NULL
  );

  CREATE TABLE session_messages (
    id         TEXT    PRIMARY KEY,
    sessionId  TEXT    NOT NULL,
    seq        INTEGER NOT NULL,
    payload    TEXT    NOT NULL,
    searchText TEXT    NOT NULL DEFAULT '',
    hidden     INTEGER GENERATED ALWAYS AS (COALESCE(json_extract(payload, '$.hidden'), 0)) STORED,
    createdAt  INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );

  CREATE VIRTUAL TABLE session_messages_fts USING fts5 (
    searchText,
    content='session_messages',
    content_rowid='rowid',
    tokenize='trigram'
  );
  CREATE TRIGGER session_messages_fts_after_insert AFTER INSERT ON session_messages BEGIN
    INSERT INTO session_messages_fts (rowid, searchText) VALUES (new.rowid, new.searchText);
  END;
  CREATE TRIGGER session_messages_fts_after_delete AFTER DELETE ON session_messages BEGIN
    INSERT INTO session_messages_fts (session_messages_fts, rowid, searchText)
      VALUES ('delete', old.rowid, old.searchText);
  END;
  CREATE TRIGGER session_messages_fts_after_update AFTER UPDATE OF searchText ON session_messages BEGIN
    INSERT INTO session_messages_fts (session_messages_fts, rowid, searchText)
      VALUES ('delete', old.rowid, old.searchText);
    INSERT INTO session_messages_fts (rowid, searchText) VALUES (new.rowid, new.searchText);
  END;

  CREATE TABLE session_inbox (
    id        TEXT    PRIMARY KEY,
    sessionId TEXT    NOT NULL,
    seq       INTEGER NOT NULL,
    payload   TEXT    NOT NULL,
    priority  TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.priority')) STORED
  );

  CREATE TABLE assets (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    sha256    TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.sha256')) STORED,
    createdAt INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );
  CREATE UNIQUE INDEX assets_sha256 ON assets (sha256);

  CREATE TABLE asset_files (
    assetId    TEXT NOT NULL,
    endpointId TEXT NOT NULL,
    fileId     TEXT NOT NULL,
    PRIMARY KEY (assetId, endpointId)
  );

  CREATE TABLE notices (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    sessionId TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.sessionId')) STORED,
    createdAt INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );
  CREATE INDEX notices_order ON notices (createdAt DESC, id);
  CREATE INDEX notices_session ON notices (sessionId, createdAt DESC, id);

  CREATE TABLE credentials (
    id        TEXT PRIMARY KEY,
    payload   TEXT    NOT NULL,
    digest    TEXT    GENERATED ALWAYS AS (json_extract(payload, '$.digest')) STORED,
    createdAt INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.createdAt')) STORED
  );
  CREATE INDEX credentials_digest ON credentials (digest);

  CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

function writeSchema7Store(dir: string): string {
  const file = join(dir, "ai-zen.db");
  const db = new DatabaseSync(file);
  try {
    db.exec(LEGACY_SCHEMA_7);
    db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run("schema_version", "7");

    db.prepare("INSERT INTO workspaces (id, payload) VALUES (?, ?)").run(
      "ws-legacy",
      JSON.stringify({
        id: "ws-legacy",
        cwd: "/tmp/legacy-project",
        name: "旧项目",
        createdAt: 1_700_000_000_000,
      }),
    );

    db.prepare("INSERT INTO sessions (id, payload) VALUES (?, ?)").run(
      "s-legacy",
      JSON.stringify({
        id: "s-legacy",
        workspaceId: "ws-legacy",
        name: "旧会话",
        nameSource: "user",
        pinned: true,
        agentId: "default",
        modelId: "model-legacy",
        thinkingLevel: "high",
        lineage: null,
        handoffFrom: null,
        archivedAt: null,
        createdAt: 1_700_000_000_100,
        updatedAt: 1_700_000_000_900,
        ext: { handoff: { autoHandoff: true, handoffThreshold: 1000, guardThreshold: 2000 } },
      }),
    );

    db.prepare("INSERT INTO session_tools (sessionId, payload) VALUES (?, ?)").run(
      "s-legacy",
      JSON.stringify({
        sent: [{ name: "exec", description: "run", parameters: { type: "object" } }],
        told: [],
      }),
    );

    const insertMessage = db.prepare(
      "INSERT INTO session_messages (id, sessionId, seq, payload, searchText) VALUES (?, ?, ?, ?, ?)",
    );
    insertMessage.run(
      "m-legacy-1",
      "s-legacy",
      1,
      JSON.stringify({
        id: "m-legacy-1",
        createdAt: 1_700_000_000_200,
        role: "user",
        status: "completed",
        content: [
          { type: "text", text: "旧消息 hello" },
          {
            type: "image",
            assetId: "asset-legacy",
            mimeType: "image/png",
            width: 8,
            height: 6,
          },
        ],
      }),
      "旧消息 hello",
    );
    insertMessage.run(
      "m-legacy-2",
      "s-legacy",
      2,
      JSON.stringify({
        id: "m-legacy-2",
        createdAt: 1_700_000_000_300,
        role: "assistant",
        status: "completed",
        modelId: "model-legacy",
        content: "reply",
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
      "reply",
    );

    db.prepare("INSERT INTO session_inbox (id, sessionId, seq, payload) VALUES (?, ?, ?, ?)").run(
      "inbox-legacy",
      "s-legacy",
      1,
      JSON.stringify({
        id: "inbox-legacy",
        content: "排队的话",
        createdAt: 1_700_000_000_400,
        priority: "high",
        source: { kind: "user" },
        key: "idem-1",
      }),
    );

    db.prepare("INSERT INTO notices (id, payload) VALUES (?, ?)").run(
      "notice-legacy",
      JSON.stringify({
        id: "notice-legacy",
        level: "info",
        code: "legacy",
        sessionId: "s-legacy",
        message: "通知",
        durationMs: 12,
        createdAt: 1_700_000_000_500,
      }),
    );

    db.prepare("INSERT INTO assets (id, payload) VALUES (?, ?)").run(
      "asset-legacy",
      JSON.stringify({
        id: "asset-legacy",
        sha256: "a".repeat(64),
        mime: "image/png",
        name: "a.png",
        size: 123,
        createdAt: 1_700_000_000_600,
        width: 8,
        height: 6,
      }),
    );

    db.prepare("INSERT INTO asset_files (assetId, endpointId, fileId) VALUES (?, ?, ?)").run(
      "asset-legacy",
      "ep-legacy",
      "file-legacy",
    );

    db.prepare("INSERT INTO credentials (id, payload) VALUES (?, ?)").run(
      "cred-legacy",
      JSON.stringify({
        id: "cred-legacy",
        digest: "b".repeat(16),
        note: "note",
        createdAt: 1_700_000_000_700,
        revokedAt: null,
      }),
    );

    db.exec("PRAGMA user_version = 2");
  } finally {
    db.close();
  }
  return file;
}

describe("sqlite 7 → 11 字段迁移", () => {
  it("过旧版本（schema_version=6）：不做迁移，仍归档旧库并新建空库", async () => {
    const dir = tempDir();
    const file = await writeStore(dir);
    setSchemaVersion(file, 6);

    const store = await SqliteStore.open(file);
    try {
      expect(store.archivedDatabase?.archived).toContain(".bak-");
      expect(await store.sessions.list()).toEqual([]);
      expect(await store.workspaces.list()).toEqual([]);
    } finally {
      await store.close();
    }

    expect(archivesIn(dir)).toHaveLength(1);
    const kept = store.archivedDatabase?.archived as string;
    const db = new DatabaseSync(kept);
    try {
      expect(
        Number(
          (
            db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
              { value?: unknown } | undefined
          )?.value,
        ),
      ).toBe(6);
    } finally {
      db.close();
    }
  });

  it("旧列名与 payload 键搬到新结构：不归档、行数不变、关键字段读得出来", async () => {
    const dir = tempDir();
    const file = writeSchema7Store(dir);

    const store = await SqliteStore.open(file);
    try {
      expect(store.archivedDatabase).toBeUndefined();
      expect(archivesIn(dir)).toEqual([]);

      expect(await store.workspaces.list()).toEqual([
        {
          id: "ws-legacy",
          cwd: "/tmp/legacy-project",
          name: "旧项目",
          created_at: 1_700_000_000_000,
        },
      ]);

      expect((await store.workspaces.byCwd("/tmp/legacy-project"))?.id).toBe("ws-legacy");
      expect((await store.sessions.listByWorkspace("ws-legacy")).map((row) => row.id)).toEqual([
        "s-legacy",
      ]);

      const session = await store.sessions.get("s-legacy");
      expect(session).toMatchObject({
        id: "s-legacy",
        workspace_id: "ws-legacy",
        name_source: "user",
        pinned: true,
        agent_id: "default",
        model_id: "model-legacy",
        reasoning_level: "high",
        handoff_from: null,
        archived_at: null,
        created_at: 1_700_000_000_100,
        updated_at: 1_700_000_000_900,
      });
      expect(session?.ext).toEqual({
        handoff: { auto_handoff: "on", handoff_threshold: 1000, guard_threshold: 2000 },
      });

      expect((await store.sessionTools.get("s-legacy"))?.sent[0]?.name).toBe("exec");

      const messages = await store.sessionMessages.listBySession("s-legacy");
      expect(messages.map((row) => row.id)).toEqual(["m-legacy-1", "m-legacy-2"]);
      expect(messages[0]).toMatchObject({
        created_at: 1_700_000_000_200,
        content: [
          { type: "text", text: "旧消息 hello" },
          { type: "image", asset_id: "asset-legacy", mime_type: "image/png", width: 8, height: 6 },
        ],
      });
      expect(messages[1]).toMatchObject({
        created_at: 1_700_000_000_300,
        model_id: "model-legacy",
        content: "reply",
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });

      const hits = await store.search.messages("hello", { session_id: "s-legacy" }, 10);
      expect(hits.map((hit) => hit.message_id)).toEqual(["m-legacy-1"]);
      expect(hits[0]?.message.created_at).toBe(1_700_000_000_200);

      expect(await store.sessionInbox.listBySession("s-legacy")).toEqual([
        {
          id: "inbox-legacy",
          content: "排队的话",
          created_at: 1_700_000_000_400,
          priority: "high",
          source: { kind: "user" },
          key: "idem-1",
        },
      ]);

      expect((await store.notices.listBySession("s-legacy")).map((row) => row.id)).toEqual([
        "notice-legacy",
      ]);
      expect(await store.notices.get("notice-legacy")).toEqual({
        id: "notice-legacy",
        level: "info",
        code: "legacy",
        session_id: "s-legacy",
        message: "通知",
        duration_ms: 12,
        created_at: 1_700_000_000_500,
      });

      expect(await store.assets.get("asset-legacy")).toEqual({
        id: "asset-legacy",
        sha256: "a".repeat(64),
        mime: "image/png",
        name: "a.png",
        size: 123,
        created_at: 1_700_000_000_600,
        width: 8,
        height: 6,
      });
      expect(await store.assets.fileIdOf("asset-legacy", "ep-legacy")).toBe("file-legacy");

      expect(await store.credentials.get("cred-legacy")).toEqual({
        id: "cred-legacy",
        digest: "b".repeat(16),
        note: "note",
        created_at: 1_700_000_000_700,
        revoked_at: null,
      });
    } finally {
      await store.close();
    }

    const db = new DatabaseSync(file);
    try {
      const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
        { value?: unknown } | undefined;
      expect(Number(version?.value)).toBe(11);
      expect(Number(db.prepare("PRAGMA user_version").get()?.user_version)).toBe(2);
      expect(db.prepare("SELECT COUNT(*) AS n FROM workspaces").get()?.n).toBe(1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()?.n).toBe(1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM session_tools").get()?.n).toBe(1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM session_messages").get()?.n).toBe(2);
      expect(db.prepare("SELECT COUNT(*) AS n FROM session_inbox").get()?.n).toBe(1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM notices").get()?.n).toBe(1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM assets").get()?.n).toBe(1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM asset_files").get()?.n).toBe(1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM credentials").get()?.n).toBe(1);
      const columns = (
        db.prepare("PRAGMA table_xinfo(sessions)").all() as { name?: unknown }[]
      ).map((row) => String(row.name));
      expect(columns).toContain("workspace_id");
      expect(columns).not.toContain("workspaceId");
      expect(
        db.prepare("SELECT session_id FROM session_messages WHERE id = ?").get("m-legacy-2")
          ?.session_id,
      ).toBe("s-legacy");
      expect(
        db.prepare("SELECT asset_id, endpoint_id, fileId FROM asset_files").get(),
      ).toMatchObject({
        asset_id: "asset-legacy",
        endpoint_id: "ep-legacy",
        fileId: "file-legacy",
      });
      expect(
        db.prepare("SELECT searchText FROM session_messages WHERE id = ?").get("m-legacy-1")
          ?.searchText,
      ).toBe("旧消息 hello");
    } finally {
      db.close();
    }
    expect(archivesIn(dir)).toEqual([]);
  });

  it("迁移后再次打开：不再迁移，行数与字段照旧，也不留档", async () => {
    const dir = tempDir();
    const file = writeSchema7Store(dir);
    const first = await SqliteStore.open(file);
    await first.close();
    const logFile = join(dir, "logs", "store.log");
    const before = readFileSync(logFile, "utf8");
    expect(before).toContain("migrated from schema_version=7 to 11");

    const second = await SqliteStore.open(file);
    try {
      expect(second.archivedDatabase).toBeUndefined();
      expect((await second.sessions.list()).map((row) => row.id)).toEqual(["s-legacy"]);
      expect((await second.sessions.get("s-legacy"))?.model_id).toBe("model-legacy");
      expect(await second.sessionMessages.listBySession("s-legacy")).toHaveLength(2);
    } finally {
      await second.close();
    }

    const after = readFileSync(logFile, "utf8").slice(before.length);
    expect(after).toContain("same version, using it as is");
    expect(after).not.toContain("migrated from schema_version=");
    expect(archivesIn(dir)).toEqual([]);
  });

  it("schema 8 的布尔开关并进三态：停在旧缺省的主会话取关闭、子会话取智能，改过的照旧，存档的是关闭", async () => {
    const dir = tempDir();
    const file = join(dir, "ai-zen.db");
    const store = await SqliteStore.open(file);
    await store.workspaces.put(WORKSPACE);
    const withSwitch = (id: string, switchValue: boolean, rest: Record<string, unknown>) => ({
      ...SESSION,
      id,
      ext: {
        handoff: { auto_handoff: switchValue, handoff_threshold: 1000, guard_threshold: 2000 },
      },
      ...rest,
    });
    await store.sessions.put(withSwitch("s-root-default", false, {}));
    await store.sessions.put(withSwitch("s-root-switched-on", true, {}));
    await store.sessions.put(withSwitch("s-child-default", true, { lineage: "s-root-default" }));
    await store.sessions.put(
      withSwitch("s-child-switched-off", false, { lineage: "s-root-default" }),
    );
    await store.sessions.put(withSwitch("s-archived", false, { archived_at: 1_700_000_001_000 }));
    await store.close();
    setSchemaVersion(file, 8);

    const migrated = await SqliteStore.open(file);
    try {
      expect(migrated.archivedDatabase).toBeUndefined();
      const modeOf = async (id: string) =>
        ((await migrated.sessions.get(id))?.ext.handoff as { auto_handoff?: unknown } | undefined)
          ?.auto_handoff;
      expect(await modeOf("s-root-default")).toBe("off");
      expect(await modeOf("s-root-switched-on")).toBe("on");
      expect(await modeOf("s-child-default")).toBe("smart");
      expect(await modeOf("s-child-switched-off")).toBe("off");
      expect(await modeOf("s-archived")).toBe("off");
    } finally {
      await migrated.close();
    }
  });

  it("schema 9 的库补建 schedules 表与索引：不归档、旧行保留、版本记到 11、任务行可读写", async () => {
    const dir = tempDir();
    const file = await writeStore(dir);
    const raw = new DatabaseSync(file);
    try {
      raw.exec("DROP INDEX IF EXISTS schedules_next_run");
      raw.exec("DROP TABLE schedules");
      raw.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("9");
    } finally {
      raw.close();
    }

    const migrated = await SqliteStore.open(file);
    const row = {
      id: "schedule-one",
      target: { kind: "session" as const, session_id: SESSION.id },
      message: "汇总收盘情况",
      rule: { kind: "cron" as const, expr: "0 15 * * 1-5", tz: "Asia/Shanghai" },
      missed: "once" as const,
      enabled: true,
      created_by: null,
      next_run_at: 1_700_000_100_000,
      last_run_at: null,
      last_status: null,
      last_error: null,
      created_at: 1_700_000_000_000,
      updated_at: 1_700_000_000_000,
    };
    try {
      expect(migrated.archivedDatabase).toBeUndefined();
      expect((await migrated.sessions.get(SESSION.id))?.name).toBe(SESSION.name);
      expect(await migrated.schedules.list()).toEqual([]);
      await migrated.schedules.put(row);
      expect(await migrated.schedules.get(row.id)).toEqual(row);
      expect(await migrated.schedules.list()).toEqual([row]);
      expect(await migrated.schedules.delete(row.id)).toBe(true);
      expect(await migrated.schedules.delete(row.id)).toBe(false);
    } finally {
      await migrated.close();
    }
    expect(archivesIn(dir)).toEqual([]);
    expect(readFileSync(join(dir, "logs", "store.log"), "utf8")).toContain(
      "migrated from schema_version=9 to 11:",
    );
    const db = new DatabaseSync(file);
    try {
      expect(
        Number(
          (
            db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
              { value?: unknown } | undefined
          )?.value,
        ),
      ).toBe(11);
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schedules'")
          .get(),
      ).toBeDefined();
    } finally {
      db.close();
    }
  });

  it("schema 10 的库补建会话、消息与收件箱索引：不归档、版本记到 11", async () => {
    const dir = tempDir();
    const file = await writeStore(dir);
    const raw = new DatabaseSync(file);
    try {
      raw.exec(
        "DROP INDEX session_messages_session_seq; DROP INDEX session_inbox_session_seq; DROP INDEX sessions_workspace;",
      );
      raw.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("10");
    } finally {
      raw.close();
    }

    const migrated = await SqliteStore.open(file);
    try {
      expect((await migrated.sessions.list()).map((row) => row.id)).toEqual([SESSION.id]);
    } finally {
      await migrated.close();
    }
    expect(archivesIn(dir)).toEqual([]);
    const db = new DatabaseSync(file);
    try {
      expect(
        Number(
          (
            db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
              { value?: unknown } | undefined
          )?.value,
        ),
      ).toBe(11);
      const indexes = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('sessions_workspace', 'session_messages_session_seq', 'session_inbox_session_seq') ORDER BY name",
        )
        .all()
        .map((row) => String(row.name));
      expect(indexes).toEqual([
        "session_inbox_session_seq",
        "session_messages_session_seq",
        "sessions_workspace",
      ]);
    } finally {
      db.close();
    }
  });

  it("迁移中途失败：回滚后归档旧库并新建空库，日志写清原因，旧行留在归档里", async () => {
    const dir = tempDir();
    const file = writeSchema7Store(dir);
    const raw = new DatabaseSync(file);
    try {
      raw.exec("ALTER TABLE session_tools RENAME COLUMN sessionId TO legacySessionId");
    } finally {
      raw.close();
    }

    const warnings: string[] = [];
    const store = await SqliteStore.open(file, {
      info: () => undefined,
      warn: (line) => warnings.push(line),
      error: () => undefined,
    });
    try {
      expect(store.archivedDatabase).toBeDefined();
      expect(store.archivedDatabase?.archived).toContain(".bak-");
      expect(await store.sessions.list()).toEqual([]);
      expect(await store.workspaces.list()).toEqual([]);
      expect(warnings.some((line) => line.includes("Could not migrate"))).toBe(true);
      expect(warnings.some((line) => line.includes("sessionId"))).toBe(true);
    } finally {
      await store.close();
    }

    const log = readFileSync(join(dir, "logs", "store.log"), "utf8");
    expect(log).toContain("migrating from schema_version=7 to 11 failed");
    expect(log).toContain("archiving the old database and creating an empty one");

    const kept = store.archivedDatabase?.archived as string;
    expect(archivesIn(dir)).toHaveLength(1);
    const archived = new DatabaseSync(kept);
    try {
      expect(
        Number(
          (
            archived.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
              { value?: unknown } | undefined
          )?.value,
        ),
      ).toBe(7);
      expect(Number(archived.prepare("SELECT COUNT(*) AS n FROM sessions").get()?.n)).toBe(1);
      expect(Number(archived.prepare("SELECT COUNT(*) AS n FROM session_messages").get()?.n)).toBe(
        2,
      );
    } finally {
      await archived.close();
    }

    const fresh = new DatabaseSync(file);
    try {
      expect(
        Number(
          (
            fresh.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
              { value?: unknown } | undefined
          )?.value,
        ),
      ).toBe(11);
      expect(Number(fresh.prepare("PRAGMA user_version").get()?.user_version)).toBe(2);
    } finally {
      fresh.close();
    }
  });
});
