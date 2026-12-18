/**
 * sqlite 那一份的两条路：版本号一致就照用，不一致就把盘上那份改名留档、起一份空库。
 *
 * 为什么值得钉住：这是唯一一处会在用户盘上动「他全部历史」的代码。走对了用户什么都没察觉
 * （版本一致那一支一步不走）；走错了的表现是「升级一次，会话全没了」—— 而残骸就在同一个目录里，
 * 他多半找不到。三格事实各自都容易写错：留档有没有发生、残骸里那份是不是原样、空库能不能起来。
 *
 * 这里**不测迁移**：没有哪一版旧库是需要搬过来的东西（只有新版与老版两件事，老版那份库的形状与
 * 语义都不在这一版里）。**版本号真的不同**一律按「这是另一份东西」处置 —— 留档、建空库、说一声。
 *
 * 而**读不出版本**（抛错、表不在、值不是数字）是另一件事：拒开，不归档也不建空库（2026-12-17
 * 那两次丢库就是「读错也当 0 版去归档」走出来的）；开库那一步的流水落在 `logs/store.log`。
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "./SqliteStore.js";

/** 造一行项目与一行会话：留档之后要断言「残骸里它们还在」，空库里要断言「一条都没有」 */
const WORKSPACE = {
  id: "ws-one",
  cwd: "/tmp/store-archive-project",
  name: "这一段的项目",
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

/** 用例各开一个临时目录；`afterEach` 一个个删掉（不删的话每跑一次就在 /tmp 留一份库） */
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agents-store-archive-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 库里那一格「数据的代」（`PRAGMA user_version`）：另开一个连接读，读的就是盘上那一份 */
function userVersionOf(file: string): number {
  const db = new DatabaseSync(file);
  try {
    return Number(db.prepare("PRAGMA user_version").get()?.user_version);
  } finally {
    db.close();
  }
}

/** 把盘上那份库的形状版本改成另一个数：模拟「上一版的形状写的」 */
function setSchemaVersion(file: string, version: number): void {
  const db = new DatabaseSync(file);
  try {
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(version));
  } finally {
    db.close();
  }
}

/** 把盘上那份库的那一格代改成另一个数：模拟「另一代的库」 */
function setUserVersion(file: string, version: number): void {
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA user_version = ${version}`);
  } finally {
    db.close();
  }
}

/** 同一个目录里那几份残骸：名字里带 `.bak-` 的 */
function archivesIn(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.includes(".bak-"));
}

/** 写一份带一行项目与一行会话的库，交回它的路径 */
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
      // 三格一起断言：留档发生了、交回的那两条路径指得对、新库由这一版写好了版本号
      expect(store.archivedDatabase).toBeDefined();
      expect(store.archivedDatabase?.file).toBe(file);
      expect(store.archivedDatabase?.archived).toContain(".bak-");
      // 新库是空的：用户看到的就是「一段会话都没有」
      expect(store.sessions.list()).toEqual([]);
      expect(store.workspaces.list()).toEqual([]);
      // 新库由这一版写好了：代是这一代的，形状版本也补上了
      expect(userVersionOf(file)).toBe(2);
    } finally {
      store.close();
    }

    // 残骸里那一行还在：留档不是删掉，用户拿 sqlite 打得开
    const kept = store.archivedDatabase?.archived as string;
    expect(archivesIn(dir)).toHaveLength(1);
    const db = new DatabaseSync(kept);
    try {
      expect(
        Number(
          (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
            | { value?: unknown }
            | undefined)?.value,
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

    expect(() => new SqliteStore(file)).toThrowError(/不是这一代的/);
    expect(() => new SqliteStore(file)).toThrowError(/user_version 是 1/);

    // 拒开就是拒开：不归档、不重建、不改文件（「隔离」不是「顺手把你那份换掉」）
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

    expect(() => new SqliteStore(file)).toThrowError(/读不出库的形状版本/);

    // 拒开就是拒开：不归档、不重建、文件原样（那份东西到底是别人的还是写坏了，轮不到我们拍板）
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

      expect(() => new SqliteStore(file)).toThrowError(/读不出库的形状版本/);
      expect(archivesIn(dir)).toEqual([]);
      expect(readFileSync(file).equals(before)).toBe(true);
    }
  });

  it("开库流水落盘：一致 / 归档 / 拒开 三档各有一句，且带着当时读到的版本号", () => {
    const dir = tempDir();
    const file = writeStore(dir);
    const logFile = join(dir, "logs", "store.log");

    // 一致
    const same = new SqliteStore(file);
    same.close();
    let text = readFileSync(logFile, "utf8");
    expect(text).toContain("schema_version=6（这一版要的是 6）");
    expect(text).toContain("版本一致，照用");

    // 版本不同 → 归档：两句都要记，归档后的名字也在
    setSchemaVersion(file, 999);
    const archived = new SqliteStore(file);
    const kept = archived.archivedDatabase?.archived as string;
    archived.close();
    text = readFileSync(logFile, "utf8");
    expect(text).toContain("schema_version=999（这一版要的是 6）");
    expect(text).toContain(`归档为 ${kept}`);

    // 拒开那一条（把那格改成不是数字）：流水里要看得见为什么拒
    const db = new DatabaseSync(file);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("不是数字");
    db.close();
    expect(() => new SqliteStore(file)).toThrowError(/读不出库的形状版本/);
    text = readFileSync(logFile, "utf8");
    expect(text).toContain("schema_version 读不出（");
    expect(text).toContain("拒开：不归档、不重建");
  });

  it("盘上没有库时也记一句（新建 / 0 字节）：那一趟本来就没历史可留", () => {
    const dir = tempDir();
    const file = join(dir, "ai-zen.db");
    const store = new SqliteStore(file);
    store.close();
    expect(readFileSync(join(dir, "logs", "store.log"), "utf8")).toContain(
      "盘上没有旧库（文件不在或 0 字节）：按这一版直接建",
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

    // 反复启动不该多出第二份残骸（「什么时候查就什么时候改名」那种写法就犯在这里）
    expect(archivesIn(dir)).toEqual([]);
  });
});
