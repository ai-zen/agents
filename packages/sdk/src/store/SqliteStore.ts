/**
 * 存储契约的落盘实现：行表一律是「`id` + `payload` 整条 JSON + 需要排序或过滤的那几格生成列」。
 * 关掉进程再开，行还在原处；内存实现那一份重启即丢，差别只在这里。
 */
import { mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import { assetRowSchema } from "../asset/records.js";
import { noticeRowSchema, type NoticeRow } from "../notice/records.js";
import { sessionRowSchema, type SessionRow } from "../session/records.js";
import { workspaceRowSchema, type WorkspaceRow } from "../workspace/records.js";
import type {
  AssetsStore,
  CredentialsStore,
  InboxEntry,
  InboxStore,
  MessageRow,
  MessagesStore,
  NoticesStore,
  SearchStore,
  SessionsStore,
  Store,
  WorkspacesStore,
} from "./Store.js";

/** 一份不落文件的库：用例拿它顶掉真库，进程退出就没了 */
const IN_MEMORY = ":memory:";

/**
 * 库的形状版本。改了表、加了列、换了索引就把它加一，版本对不上的一律删库重建。
 * 这里会出什么错：改成「缺什么补什么」式的增量迁移，两种旧形状同时在野外时总会漏掉一种，
 * 漏掉的那一种不报错，它只是把某几列读成 null。
 */
const SCHEMA_VERSION = 4;

/** 库文件与它旁边那两个 WAL 边写日志：删库要三个一起删，留下的那一份还是旧账 */
const DATABASE_SUFFIXES = ["", "-wal", "-shm"] as const;

/**
 * 表在这里就地建出来，没有迁移。
 * 三处形状值得记：`workspaces.cwd` 与 `sessions.workspaceId` 是生成列，唯一索引与外键挂在这两格上，
 * 「一个目录只有一行」「删项目连带删它名下的会话」由库自己把关，不靠先查再写（那两步之间会漏）；
 * 排序用的 `createdAt` / `updatedAt` / `pinned` 也是生成列，顺序在 SQL 里排完再出来；
 * 会话行里的 `ext` 那一袋 JSON 留在 payload 里，不进索引。
 */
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

  CREATE TABLE IF NOT EXISTS messages (
    id        TEXT    PRIMARY KEY,
    sessionId TEXT    NOT NULL,
    seq       INTEGER NOT NULL,
    payload   TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS inbox (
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
`;

/** 一行的 payload 那一格读成 JSON。列声明成 TEXT NOT NULL，读回来不是字符串只有一种来路：库被人改过 */
function jsonOf(row: Record<string, SQLOutputValue>): unknown {
  const payload = row.payload;
  if (typeof payload !== "string") {
    throw new Error(`payload 那一列读回来不是字符串：${String(payload)}`);
  }
  return JSON.parse(payload) as unknown;
}

/** 单行查询的结果：查不到就是 undefined，查到了才谈读得出什么 */
function jsonOfRow(row: Record<string, SQLOutputValue> | undefined): unknown {
  return row === undefined ? undefined : jsonOf(row);
}

/**
 * 载荷里那个 `id` 就是这一行的键。
 * 这里会出什么错：载荷没有字符串 `id` 时按别的东西建键，同一条消息写第二遍会多出一行，
 * 读回来时客户端看到两条一模一样的消息。
 */
function idOfPayload(payload: unknown, what: string, sessionId: string): string {
  const id = (payload as { id?: unknown } | null | undefined)?.id;
  if (typeof id !== "string") {
    throw new Error(`${what}没有字符串 id，sqlite 实现按它建键：${sessionId}`);
  }
  return id;
}

/** 一个值是不是 thenable：`batch` 只认同步的 work，异步的那个要在提交之前当场认出来 */
function isThenable(value: unknown): boolean {
  return typeof (value as { then?: unknown } | null | undefined)?.then === "function";
}

/** 库里记着的形状版本；空库读不出来，一并当成 0 */
function userVersionOf(db: DatabaseSync): number {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  return typeof version === "number" ? version : 0;
}

/** 删库：文件库连那两个 WAL 边写日志一起删；`:memory:` 没有文件，什么都不用做 */
function removeDatabaseFiles(file: string): void {
  if (file === IN_MEMORY) return;
  for (const suffix of DATABASE_SUFFIXES) rmSync(`${file}${suffix}`, { force: true });
}

/**
 * 打开一份可用的库：形状版本对不上就整份重建，然后建表、把版本写上。
 * 这里会出什么错：数据根那一层目录还没建出来时，`DatabaseSync` 报的是「打不开这个文件」，
 * 与真正的原因（父目录不在）隔了一层。
 */
function openSchema(file: string): DatabaseSync {
  if (file !== IN_MEMORY) mkdirSync(dirname(resolve(file)), { recursive: true });
  let db = new DatabaseSync(file);
  if (userVersionOf(db) !== SCHEMA_VERSION) {
    db.close();
    removeDatabaseFiles(file);
    db = new DatabaseSync(file);
  }
  // 外键默认不生效：这一条不开，删项目不会连带删它名下的会话，那些会话就成了指不到项目的孤儿
  db.exec("PRAGMA foreign_keys = ON");
  // 进程跑着的时候磁盘上会多出 -wal 与 -shm 两个文件，那是正常的；崩溃之后已提交的行还在
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(SCHEMA);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  return db;
}

/**
 * sqlite 那一份：行落在库里，重启之后还在。
 * 这里会出什么错：两个进程同时认同一个目录时，两边都会走上建行那一步，靠 `workspaces_cwd` 那条
 * 唯一索引只留一份 —— 后到的那个拿到约束错误，而不是安静的第二个真相。
 */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  /** 一次事务之内：嵌套的 BEGIN 一抛错，回滚会把外面那一段一起撤掉 */
  private inBatch = false;

  /** 收库文件路径；`:memory:` 也认，用例拿它省掉一次落盘 */
  constructor(file: string) {
    this.db = openSchema(file);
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
    /**
     * 同一行反复写只换 payload。换个 id 抢同一个目录时，拦下它的是 `workspaces_cwd` 那条唯一索引，
     * 抛出来的是 sqlite 的约束错误。
     */
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO workspaces (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    // 后建的排在前面；同一毫秒建的两行按 id 定序，否则每次列出来的先后都可能不一样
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
    /** 项目行不在时，外键会把这一条拦下来：指不到项目的会话读得出来也排不进任何列表 */
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO sessions (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    // 置顶优先、updatedAt 倒序；updatedAt 撞在同一毫秒时用 createdAt 兜底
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

  readonly messages: MessagesStore = {
    /** 同一个 id 反复写只换载荷，不动它在会话里的位置：`seq` 只在第一次落库时给 */
    upsert: (sessionId, message) => {
      const id = idOfPayload(message, "消息载荷", sessionId);
      this.db
        .prepare(
          `INSERT INTO messages (id, sessionId, seq, payload)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE sessionId = ?), ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(id, sessionId, sessionId, JSON.stringify(message));
    },
    get: (id) =>
      jsonOfRow(this.db.prepare("SELECT payload FROM messages WHERE id = ?").get(id)) as
        MessageRow | undefined,
    listBySession: (sessionId, options) => {
      const after = options?.after;
      if (after === undefined) return this.payloadsBySession<MessageRow>("messages", sessionId, -1);
      const found = this.db
        .prepare("SELECT seq FROM messages WHERE id = ? AND sessionId = ?")
        .get(after, sessionId)?.seq;
      // `after` 那条认不出来时退回整段历史
      const from = typeof found === "number" ? found : -1;
      return this.payloadsBySession<MessageRow>("messages", sessionId, from);
    },
    /** `key` 在载荷里，不在真列上：它只在重投那一查用得上，而这一查本来就是一段会话之内的 */
    byKey: (sessionId, key) =>
      jsonOfRow(
        this.db
          .prepare(
            `SELECT payload FROM messages
             WHERE sessionId = ? AND json_extract(payload, '$.key') = ?
             ORDER BY seq LIMIT 1`,
          )
          .get(sessionId, key),
      ) as MessageRow | undefined,
    deleteFrom: (sessionId, messageId) => {
      const found = this.db
        .prepare("SELECT seq FROM messages WHERE id = ? AND sessionId = ?")
        .get(messageId, sessionId)?.seq;
      // 认不出来就不删：别把「这条不在这一段里」当成「从头删到尾」
      if (typeof found !== "number") return 0;
      const result = this.db
        .prepare("DELETE FROM messages WHERE sessionId = ? AND seq >= ?")
        .run(sessionId, found);
      return Number(result.changes);
    },
    deleteBySession: (sessionId) => {
      this.db.prepare("DELETE FROM messages WHERE sessionId = ?").run(sessionId);
    },
  };

  readonly inbox: InboxStore = {
    /** 同一个 id 再插一次只换载荷，不换它在队列里的位置 */
    insert: (sessionId, entry) => {
      const id = idOfPayload(entry, "待取件", sessionId);
      this.db
        .prepare(
          `INSERT INTO inbox (id, sessionId, seq, payload)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM inbox WHERE sessionId = ?), ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(id, sessionId, sessionId, JSON.stringify(entry));
    },
    listBySession: (sessionId) => this.payloadsBySession<InboxEntry>("inbox", sessionId, -1),
    delete: (id) => {
      this.db.prepare("DELETE FROM inbox WHERE id = ?").run(id);
    },
    clear: (sessionId) => {
      const result = this.db.prepare("DELETE FROM inbox WHERE sessionId = ?").run(sessionId);
      return Number(result.changes);
    },
  };

  // 两组的方法还没定，各自先是一个空对象
  readonly notices: NoticesStore = {
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO notices (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    list: () => this.noticeRows("SELECT payload FROM notices ORDER BY createdAt DESC, id"),
    listBySession: (sessionId) =>
      this.noticeRows(
        "SELECT payload FROM notices WHERE sessionId = ? ORDER BY createdAt DESC, id",
        sessionId,
      ),
    clear: () => {
      this.db.prepare("DELETE FROM notices").run();
    },
    clearBySession: (sessionId) => {
      this.db.prepare("DELETE FROM notices WHERE sessionId = ?").run(sessionId);
    },
  };
  readonly credentials: CredentialsStore = {};
  readonly search: SearchStore = {};

  readonly assets: AssetsStore = {
    get: (id) => {
      const value = jsonOfRow(this.db.prepare("SELECT payload FROM assets WHERE id = ?").get(id));
      return value === undefined ? undefined : assetRowSchema.parse(value);
    },
    /** 同一个 id 反复写只换载荷；摘要相同而 id 不同时，拦下它的是 `assets_sha256` 那条唯一索引 */
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO assets (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    delete: (id) => {
      /** 行没了，关联也跟着没了：否则那一对会成为指不到素材的孤儿 */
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

  /**
   * 事务：BEGIN → work() → COMMIT，抛错就 ROLLBACK。
   * 这里会出什么错：work 是异步的（返回一个 thenable）时，COMMIT 会在它第一个 await 之前就执行，
   * 之后抛的错已经出了事务，那一段就成了半提交的账 —— 所以异步的 work 在这里当场回滚并报错。
   */
  batch<T>(work: () => T): T {
    if (this.inBatch) {
      throw new Error("batch 不能嵌套：里面那一层回滚会把外面那一段也一起撤掉");
    }
    this.db.exec("BEGIN");
    this.inBatch = true;
    let result: T;
    try {
      result = work();
      if (isThenable(result)) {
        throw new Error("batch 只接受同步的 work：COMMIT 会在它第一个 await 之前就执行");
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

  /** 关库：之后任何一个 prepare 都报「库没开」 */
  close(): void {
    this.db.close();
  }

  /** 一份 payload 里装着一行项目：库里的东西是外部输入，形状漂了要在这一步露出来 */
  private workspaceRows(sql: string, ...bind: string[]): WorkspaceRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => workspaceRowSchema.parse(jsonOf(row)));
  }

  /** 同上，装着一行会话 */
  private sessionRows(sql: string, ...bind: string[]): SessionRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => sessionRowSchema.parse(jsonOf(row)));
  }

  /** 同上，装着一行通知 */
  private noticeRows(sql: string, ...bind: string[]): NoticeRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => noticeRowSchema.parse(jsonOf(row)));
  }

  /**
   * 一段会话里 `seq` 大于 `afterSeq` 的那些条，按插入序。`messages` 与 `inbox` 两张表同形，
   * 表名只在这一个地方拼进来，不从外部带。
   * 载荷在这里不逐格验：这两组的形状由写它的那一拍保证，这里只是原样读回来。
   */
  private payloadsBySession<T>(
    table: "messages" | "inbox",
    sessionId: string,
    afterSeq: number,
  ): T[] {
    return this.db
      .prepare(`SELECT payload FROM ${table} WHERE sessionId = ? AND seq > ? ORDER BY seq`)
      .all(sessionId, afterSeq)
      .map((row) => jsonOf(row) as T);
  }
}
