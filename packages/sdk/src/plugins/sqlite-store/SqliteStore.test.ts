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
  createdAt: 1_700_000_000_000,
};

const SESSION = {
  id: "s-one",
  workspaceId: WORKSPACE.id,
  name: "那一段会话",
  nameSource: "user" as const,
  pinned: false,
  agentId: "default",
  modelId: null,
  thinkingLevel: null,
  lineage: null,
  createdAt: 1_700_000_000_100,
  updatedAt: 1_700_000_000_900,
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

function writeStore(dir: string): string {
  const file = join(dir, "ai-zen.db");
  const store = new SqliteStore(file);
  store.workspaces.put(WORKSPACE);
  store.sessions.put(SESSION);
  store.close();
  return file;
}

describe("sqlite 那一份：版本号对不上时怎么处置", () => {
  it("形状版本不是这一版的库：盘上那份改名留档，残骸里那一段会话还在，新库是空的", () => {
    const dir = tempDir();
    const file = writeStore(dir);
    setSchemaVersion(file, 999);

    const store = new SqliteStore(file);
    try {
      expect(store.archivedDatabase).toBeDefined();
      expect(store.archivedDatabase?.file).toBe(file);
      expect(store.archivedDatabase?.archived).toContain(".bak-");

      expect(store.sessions.list()).toEqual([]);
      expect(store.workspaces.list()).toEqual([]);

      expect(userVersionOf(file)).toBe(2);
    } finally {
      store.close();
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

  it("另一代的库（`user_version` 既不是 0 也不是 2）：拒开并说清，那份库一个字节没动、也不留档", () => {
    const dir = tempDir();
    const file = writeStore(dir);
    setUserVersion(file, 1);
    const before = readFileSync(file);
    const mtimeBefore = statSync(file).mtimeMs;

    expect(() => new SqliteStore(file)).toThrowError(/不是当前版本/);
    expect(() => new SqliteStore(file)).toThrowError(/user_version 为 1/);

    expect(archivesIn(dir)).toEqual([]);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(statSync(file).mtimeMs).toBe(mtimeBefore);
    expect(userVersionOf(file)).toBe(1);
  });

  it("不是 sqlite 的文件：拒开，一个字节不动、不留档（读不出版本就不动它）", () => {
    const dir = tempDir();
    const file = join(dir, "ai-zen.db");
    const garbage = "这不是一份库，是别的东西写进来的";
    writeFileSync(file, garbage, "utf8");

    expect(() => new SqliteStore(file)).toThrowError(/无法读取数据库结构版本/);

    expect(archivesIn(dir)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(garbage);
  });

  it("meta 表不在 / 那里不是个数字：也拒开，不当归档处理", () => {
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
      const file = writeStore(dir);
      breakIt(file);
      const before = readFileSync(file);

      expect(() => new SqliteStore(file)).toThrowError(/无法读取数据库结构版本/);
      expect(archivesIn(dir)).toEqual([]);
      expect(readFileSync(file).equals(before)).toBe(true);
    }
  });

  it("开库流水落盘：一致 / 归档 / 拒开 三档各有一句，且带着当时读到的版本号", () => {
    const dir = tempDir();
    const file = writeStore(dir);
    const logFile = join(dir, "logs", "store.log");

    const same = new SqliteStore(file);
    same.close();
    let text = readFileSync(logFile, "utf8");
    expect(text).toContain("schema_version=7（当前要求的版本为 7）");
    expect(text).toContain("版本一致，直接使用");

    setSchemaVersion(file, 999);
    const archived = new SqliteStore(file);
    const kept = archived.archivedDatabase?.archived as string;
    archived.close();
    text = readFileSync(logFile, "utf8");
    expect(text).toContain("schema_version=999（当前要求的版本为 7）");
    expect(text).toContain(`归档为 ${kept}`);

    const db = new DatabaseSync(file);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("不是数字");
    db.close();
    expect(() => new SqliteStore(file)).toThrowError(/无法读取数据库结构版本/);
    text = readFileSync(logFile, "utf8");
    expect(text).toContain("无法读取 schema_version（");
    expect(text).toContain("拒绝打开：不归档、不重建");
  });

  it("盘上没有库时也记一句（新建 / 0 字节）：那一趟本来就没历史可留", () => {
    const dir = tempDir();
    const file = join(dir, "ai-zen.db");
    const store = new SqliteStore(file);
    store.close();
    expect(readFileSync(join(dir, "logs", "store.log"), "utf8")).toContain(
      "磁盘上没有旧数据库（文件不存在或为 0 字节）：按当前版本直接创建",
    );
  });

  it("0 字节的库：没有历史可留，不留档也不多出残骸，直接起一份空的", () => {
    const dir = tempDir();
    const file = join(dir, "ai-zen.db");
    writeFileSync(file, "", "utf8");
    expect(statSync(file).size).toBe(0);

    const store = new SqliteStore(file);
    try {
      expect(store.archivedDatabase).toBeUndefined();
      expect(store.sessions.list()).toEqual([]);
    } finally {
      store.close();
    }

    expect(archivesIn(dir)).toEqual([]);
  });

  it("同一份库开两次：版本一致这条路一步不走，目录里一份残骸都不多出来，会话照旧在", () => {
    const dir = tempDir();
    const file = writeStore(dir);

    for (let round = 0; round < 2; round += 1) {
      const store = new SqliteStore(file);
      try {
        expect(store.archivedDatabase).toBeUndefined();
        expect(store.sessions.list().map((row) => row.id)).toEqual([SESSION.id]);
      } finally {
        store.close();
      }
    }

    expect(archivesIn(dir)).toEqual([]);
  });
});

function makeOldCatalogTables(
  file: string,
  rows: { endpoints?: Record<string, unknown>[]; models?: Record<string, unknown>[]; imageModels?: Record<string, unknown>[] },
): void {
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE endpoints (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE models (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE image_models (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    `);
    for (const row of rows.endpoints ?? []) {
      db.prepare("INSERT INTO endpoints (id, payload) VALUES (?, ?)").run(
        String(row.id),
        JSON.stringify(row),
      );
    }
    for (const row of rows.models ?? []) {
      db.prepare("INSERT INTO models (id, payload) VALUES (?, ?)").run(
        String(row.id),
        JSON.stringify(row),
      );
    }
    for (const row of rows.imageModels ?? []) {
      db.prepare("INSERT INTO image_models (id, payload) VALUES (?, ?)").run(
        String(row.id),
        JSON.stringify(row),
      );
    }
    db.prepare("UPDATE meta SET value = '6' WHERE key = 'schema_version'").run();
  } finally {
    db.close();
  }
}

function catalogTablesIn(file: string): string[] {
  const db = new DatabaseSync(file);
  try {
    return db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('endpoints', 'models', 'image_models') ORDER BY name",
      )
      .all()
      .map((row) => String(row.name));
  } finally {
    db.close();
  }
}

function schemaVersionIn(file: string): string | undefined {
  const db = new DatabaseSync(file);
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
      { value?: unknown } | undefined;
    return typeof row?.value === "string" ? row.value : undefined;
  } finally {
    db.close();
  }
}

describe("旧库的模型目录表：导出到 models.json 再删表", () => {
  it("三张表有行且 models.json 不存在：导出（0600）、删表、schema_version 升到 7，业务数据保留", () => {
    const dir = tempDir();
    const file = writeStore(dir);
    makeOldCatalogTables(file, {
      endpoints: [
        { id: "ep", name: "EP", apiKey: "sk-real", baseUrl: "http://127.0.0.1:1/v1", description: "" },
      ],
      models: [{ id: "m", endpointId: "ep", modelName: "m", family: "chat-completions" }],
      imageModels: [{ id: "img", endpointId: "ep", modelName: "img" }],
    });
    const modelsPath = join(dir, "models.json");

    const store = new SqliteStore(file);
    try {
      expect(store.archivedDatabase).toBeUndefined();
      expect(store.sessions.list().map((row) => row.id)).toEqual([SESSION.id]);
    } finally {
      store.close();
    }

    expect(catalogTablesIn(file)).toEqual([]);
    expect(schemaVersionIn(file)).toBe("7");
    expect(archivesIn(dir)).toEqual([]);

    const doc = JSON.parse(readFileSync(modelsPath, "utf-8")) as {
      endpoints: { id: string; apiKey: string }[];
      textModels: { id: string }[];
      imageModels: { id: string }[];
    };
    expect(doc).toEqual({
      endpoints: [
        { id: "ep", name: "EP", apiKey: "sk-real", baseUrl: "http://127.0.0.1:1/v1", description: "" },
      ],
      textModels: [{ id: "m", endpointId: "ep", modelName: "m", family: "chat-completions" }],
      imageModels: [{ id: "img", endpointId: "ep", modelName: "img" }],
    });
    expect(statSync(modelsPath).mode & 0o777).toBe(0o600);
  });

  it("models.json 已存在：不覆盖文件，直接删表并升版本", () => {
    const dir = tempDir();
    const file = writeStore(dir);
    makeOldCatalogTables(file, {
      endpoints: [{ id: "old", name: "OLD", apiKey: "old-key", baseUrl: "http://x/v1", description: "" }],
    });
    const modelsPath = join(dir, "models.json");
    const existing = '{\n  "endpoints": [],\n  "textModels": [],\n  "imageModels": []\n}\n';
    writeFileSync(modelsPath, existing, "utf8");

    const store = new SqliteStore(file);
    try {
      expect(store.archivedDatabase).toBeUndefined();
    } finally {
      store.close();
    }

    expect(catalogTablesIn(file)).toEqual([]);
    expect(schemaVersionIn(file)).toBe("7");
    expect(readFileSync(modelsPath, "utf8")).toBe(existing);
  });

  it("表在但没有行且没有 models.json：删表但不建文件", () => {
    const dir = tempDir();
    const file = writeStore(dir);
    makeOldCatalogTables(file, {});

    const store = new SqliteStore(file);
    store.close();

    expect(catalogTablesIn(file)).toEqual([]);
    expect(schemaVersionIn(file)).toBe("7");
    expect(archivesIn(dir)).toEqual([]);
    expect(readdirSync(dir).includes("models.json")).toBe(false);
  });
});
