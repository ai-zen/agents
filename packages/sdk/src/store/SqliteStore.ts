/**
 * 存储契约的落盘实现：行表一律是「`id` + `payload` 整条 JSON + 需要排序或过滤的那几格生成列」。
 * 关掉进程再开，行还在原处；内存实现那一份重启即丢，差别只在这里。
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import type { AgentNS } from "@ai-zen/agents-core";

import { stderrLog, type Log } from "../app/ports.js";
import { DATA_GENERATION } from "../app/generation.js";
import { assetRowSchema } from "../asset/records.js";
import { credentialRowSchema, type CredentialRow } from "../credential/records.js";
import type { EndpointRow, ImageModelRow, ModelRow } from "../models/records.js";
import { noticeRowSchema, type NoticeRow } from "../notice/records.js";
import { SNIPPET_LEAD, SNIPPET_LENGTH, TRIGRAM_MIN_LENGTH, searchTextOf } from "../search/text.js";
import { sessionRowSchema, type SessionRow } from "../session/records.js";
import { type SessionTools, sessionToolsSchema } from "../session/tools.js";
import { workspaceRowSchema, type WorkspaceRow } from "../workspace/records.js";
import type { ArchivedDatabase } from "./archived.js";
import type {
  AssetsStore,
  CredentialsStore,
  EndpointsStore,
  ImageModelsStore,
  ModelsStore,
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
} from "./Store.js";

/** 一份不落文件的库：用例拿它顶掉真库，进程退出就没了 */
const IN_MEMORY = ":memory:";

/**
 * 库的形状版本。改了表、加了列、换了索引就把它加一，版本对不上的一律删库重建。
 * 这里会出什么错：改成「缺什么补什么」式的增量迁移，两种旧形状同时在野外时总会漏掉一种，
 * 漏掉的那一种不报错，它只是把某几列读成 null。
 *
 * 上一版（4 → 5）加的是搜索：`session_messages` 上多了 `searchText` / `hidden` / `createdAt` 三列，
 * 以及 `session_messages_fts` 那份全文索引。加列必须重建，因为 `searchText` 是 JS 写进去的（新写入才有值），
 * 旧行的空串没法在库里补出来。
 *
 * 这一版（5 → 6）只是**两张表改名**：`messages` → `session_messages`、`inbox` → `session_inbox`（全文索引
 * `session_messages_fts` 与它的三条触发器跟着改），第三块 `session_tools` 本来就是那个名字。新版本还没发布，
 * 所以直接改名字、不写迁移：形状版本对不上就删库重建（下文），提一版就够了。
 *
 * 加一整张新表不必加一：`CREATE TABLE IF NOT EXISTS` 在旧库上补得出来，而加一等于把用户手里那份库
 * 整份改名留档 —— 他打开看到的是一段空白，代价远大于收益。要加一的是「旧行填不出新格」那一类。
 *
 * **这一格存在 `meta` 表里，不占 `PRAGMA user_version`**：后者从 2026-12-15 起记的是**数据的代**
 * （`DATA_GENERATION` = `2`，与 `app/generation.ts` 的 `"version": 2` 同一个数）。两件事分开放的理由：
 * 它们挡的不是同一种情形 —— `user_version` 挡「有人把库改了名 / 从别处拷来」（与 `<数据根>/v2/`
 * 那一层目录互为备份），形状版本是同一代内部的迁移。
 *
 * 判据一句：**`user_version` 既不是 0 也不是 2 → 拒开并说清，不归档不重建**（那一种处置是上面
 * 「形状版本对不上」的，两者的处置相反）。
 */
const SCHEMA_VERSION = 6;

/** `meta` 表里记形状版本的那一格 */
const SCHEMA_VERSION_KEY = "schema_version";

/** 库文件与它旁边那两个 WAL 边写日志：删库要三个一起删，留下的那一份还是旧账 */
const DATABASE_SUFFIXES = ["", "-wal", "-shm"] as const;

/**
 * 表在这里就地建出来，没有迁移。
 * **`session_messages` / `session_inbox` / `session_tools` 这三张是「一段会话要装载的三块」**（它的消息、
 * 还没被取走的那几句、发出去的那一份工具定义），名字对齐成 `session_` 说的是这一件事（接口那三组不跟着
 * 改名字：那一层叫 `store.sessionMessages` / `store.sessionInbox` / `store.sessionTools`）。
 * 三处形状值得记：`workspaces.cwd` 与 `sessions.workspaceId` 是生成列，唯一索引与外键挂在这两格上，
 * 「一个目录只有一行」「删项目连带删它名下的会话」由库自己把关，不靠先查再写（那两步之间会漏）；
 * 排序用的 `createdAt` / `updatedAt` / `pinned` 也是生成列，顺序在 SQL 里排完再出来；
 * 会话行里的 `ext` 那一袋 JSON 留在 payload 里，不进索引。
 *
 * `session_messages` 另外三格：`searchText` 是喂给全文索引的纯文本（JS 在写入那一刻算出来，见
 * `search/text.ts` 的 `searchTextOf`），`hidden` 与 `createdAt` 是从载荷里抬出来的生成列
 * （搜索按前者过滤、按后者倒序）。`session_messages_fts` 是 `session_messages.searchText` 的索引，
 * 不是第二份消息：它是 external content 表，正文仍然读 `session_messages`，这里只存分词结果 —— 同步只有触发器这一条实现，
 * 因为写消息这条路的入口就是 `session_messages` 表，不存在「某条写路径忘了同步」的处境（反过来，那种
 * 「记得同时写索引」的函数一旦被绕过就是安静地少索引）。触发器指向 `session_messages`，所以这一段必须写在
 * 建表之后。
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

  CREATE TABLE IF NOT EXISTS endpoints (
    id      TEXT PRIMARY KEY,
    payload TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS models (
    id      TEXT PRIMARY KEY,
    payload TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS image_models (
    id      TEXT PRIMARY KEY,
    payload TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

/**
 * 片段那一格：命中位置之前留 `SNIPPET_LEAD` 个字、一共 `SNIPPET_LENGTH` 个字；关键词在正文里
 * 找不到（只在大写上对得上）就从头截一段。算式与 `search/text.ts` 的 `snippetOf` 是同一条。
 *
 * 三处都写成 `m.searchText`：FTS 那一支里联着两张表，不限定就是歧义列。
 */
const SNIPPET = `CASE
      WHEN instr(m.searchText, ?) > 0
        THEN substr(m.searchText, max(1, instr(m.searchText, ?) - ${SNIPPET_LEAD}), ${SNIPPET_LENGTH})
      ELSE substr(m.searchText, 1, ${SNIPPET_LENGTH})
    END AS snippet`;

/** `\`、`%`、`_` 在关键词里是真的字符：不转义就会被 `LIKE` 当成通配 */
function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (character) => `\\${character}`);
}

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

/** 库里记着的那一格（`PRAGMA user_version`）：这一代是 `DATA_GENERATION`，空库读不出来当 0 */
function userVersionOf(db: DatabaseSync): number {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  return typeof version === "number" ? version : 0;
}

/**
 * 读库里记着的那一格**形状**版本（`meta` 表）。
 *
 * 为何不占 `PRAGMA user_version`：那一格现在记的是「数据的代」（`DATA_GENERATION`，与
 * `app/generation.ts` 同一个数）。两件事挤在一格里，就分不出「这份库不是我们的」与「这份库是
 * 上一版的形状」—— 而这两种要做的处置相反。
 *
 * **读不出来与「版本不同」是两件事**（`ok: false` 与 `ok: true`）：前者只能说「这一份我没认出来」
 * （抛错、表不在、行不在、值不是数），把它当 0 版去归档，就把一次瞬时读错变成了「用户的全部历史
 * 换个名字、库变空」—— 2026-12-17 那两次事故就是这条路。后者才是「上一版的形状」，那一条才归档。
 */
type SchemaVersionReading =
  | { readonly ok: true; readonly version: number }
  | { readonly ok: false; readonly why: string };

function schemaVersionOf(db: DatabaseSync): SchemaVersionReading {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(SCHEMA_VERSION_KEY) as
      | { value?: unknown }
      | undefined;
    if (row === undefined) {
      return { ok: false, why: `meta 表里没有 ${SCHEMA_VERSION_KEY} 这一行` };
    }
    const version = Number(row.value);
    if (!Number.isFinite(version)) {
      return {
        ok: false,
        why: `meta 表里 ${SCHEMA_VERSION_KEY} 的值 ${JSON.stringify(row.value)} 不是数字`,
      };
    }
    return { ok: true, version };
  } catch (cause) {
    return { ok: false, why: `读 meta 表时出错：${describeCause(cause)}` };
  }
}

/** 一句能落进日志的出错原因（带 name / code，省得到时候只能猜 `database is locked` 是哪一类） */
function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    const code = (cause as { code?: unknown }).code;
    return typeof code === "string" || typeof code === "number"
      ? `${cause.name}(${String(code)}): ${cause.message}`
      : `${cause.name}: ${cause.message}`;
  }
  return String(cause);
}

/**
 * 开库那一步的流水：`<库所在目录>/logs/store.log`，只追加。
 *
 * 为什么落文件、不只走 `log`（stderr）：这一步是全仓唯一会改用户那份库的地方（换名归档 / 建空库 /
 * 拒开），事后要能回答「那一刻读到的两个版本是多少、读它有没有抛错、判据怎么走的、改成什么名字了」。
 * 而 stderr 只活在起这台宿主的那个终端里（`pnpm dev` 是 inherit，终端一关就没了）—— 2026-12-17
 * 三次归档里后两次连「当时读到的版本是多少」都无处可查。
 *
 * 写失败一律吞掉：日志写不进去（权限 / 盘满）不许把开库拖死 —— 它是旁证，不是主事。
 */
const STORE_LOG = "store.log";

function appendStoreLog(file: string, lines: readonly string[]): void {
  if (file === IN_MEMORY) return;
  try {
    const target = join(dirname(resolve(file)), "logs", STORE_LOG);
    mkdirSync(dirname(target), { recursive: true });
    const at = new Date().toISOString();
    appendFileSync(target, lines.map((line) => `${at} ${line}\n`).join(""));
  } catch {
    // 旁证失败不打断主事
  }
}

/**
 * 删库：文件库连那两个 WAL 边写日志一起删；`:memory:` 没有文件，什么都不用做。
 * 只用于「盘上那份什么都没有」（文件不在，或者 0 字节）：有内容的旧库一律走
 * {@link archiveDatabase} 改名留档，不在这里删。
 */
function removeDatabaseFiles(file: string): void {
  if (file === IN_MEMORY) return;
  for (const suffix of DATABASE_SUFFIXES) rmSync(`${file}${suffix}`, { force: true });
}

/** 盘上那份有没有内容：文件不在、或者 0 字节，都算「没有什么可留的」 */
function hasBytes(file: string): boolean {
  if (file === IN_MEMORY) return false;
  try {
    return statSync(file).size > 0;
  } catch {
    return false;
  }
}

/**
 * 把旧格式的那份库改名留档，交回残骸的新名字。
 *
 * 撞名就带序号，绝不覆盖上一份残骸 —— 与 `config/bootstrap.ts:288-296` 的 `archiveBroken` 同一手法：
 * 残骸是唯一能查回「我原来有哪些会话」的地方，覆盖它等于第二次丢一遍。
 * `-wal` / `-shm` 跟着一起搬：它们属于那一份库，留下的话下一个库会看到一段不属于自己的边写日志。
 */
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

/**
 * 打开一份可用的库：先看它是哪一代的，再看它的形状版本对不对，然后建表、把两格版本写上。
 *
 * **两格各管一件事，处置相反**：
 *
 * - `PRAGMA user_version` = **数据的代**（`DATA_GENERATION` = `2`，与 `app/generation.ts` 的
 *   `"version": 2` 同一个数）。**既不是 0 也不是 2 → 拒开并说清，不归档不重建**（往上抛）：那份
 *   不是我们的数据，改名留档与覆盖都是替别人做的决定；
 * - `meta` 表里那一格 = **库的形状版本**（`SCHEMA_VERSION`）。对不上就把盘上那份改名留档，再按新版
 *   建一份。
 *
 * 留档而不是删掉：用户的历史全在这一份库里，删掉等于升级一次就抹掉他所有会话。残骸仍在原目录，
 * 名字里带着那一回的时间戳（`<库文件>.bak-<时间戳>`），想查回什么随时能拿 sqlite 打开它。
 * 版本已经一致时这一整套一步都不走 —— 反复启动不会多出第二份残骸。
 *
 * **改名发生在打开之前**：这一句 `new DatabaseSync(file)` 刚回来，`SCHEMA` 没跑、`journal_mode`
 * 也没切到 WAL，进程里没有任何一处往这份文件写过东西（写入口全在 `SqliteStore` 的方法上，而那些
 * 方法要等构造函数交回实例才轮得到）。所以改名搬的只是盘上那份旧文件与它自己的两个边写日志，
 * 不是「一边写一边换手」。
 *
 * 这里会出什么错：数据根那一层目录还没建出来时，`DatabaseSync` 报的是「打不开这个文件」，
 * 与真正的原因（父目录不在）隔了一层。
 */
function openSchema(file: string, log: Log): {
  readonly db: DatabaseSync;
  readonly archived: ArchivedDatabase | undefined;
} {
  if (file !== IN_MEMORY) mkdirSync(dirname(resolve(file)), { recursive: true });
  // 打开之前先看盘上那份有没有东西：全新的一份数据根里还没有这个文件，也就没有历史可留
  const bytes = hasBytes(file) ? statSync(file).size : 0;
  const hadBytes = bytes > 0;
  let db = new DatabaseSync(file);
  let archived: ArchivedDatabase | undefined;
  /** 这一次开库的流水：每一条分岔都记一句，末尾一次性落盘（见 `appendStoreLog`） */
  const ledger: string[] = [`open "${file}"（盘上 ${bytes} 字节）`];

  let generation: number | undefined;
  try {
    generation = userVersionOf(db);
  } catch (cause) {
    // 连 `PRAGMA user_version` 都读不出来：那不是一份库（更像一枚坏文件）
    generation = undefined;
    ledger.push(`user_version 读不出：${describeCause(cause)}`);
  }
  ledger.push(`user_version=${String(generation)}（这一代要的是 ${String(DATA_GENERATION)}）`);
  if (generation !== undefined && generation !== 0 && generation !== DATA_GENERATION) {
    // 另一代的库：**拒开**，不归档也不重建 —— 那份不是我们的数据，改名留档与覆盖都是替别人做的决定
    ledger.push(`拒开：user_version ${String(generation)} 不是这一代（不归档、不重建）`);
    db.close();
    appendStoreLog(file, ledger);
    throw new Error(
      `「${file}」里的库不是这一代的：它的 user_version 是 ${String(generation)}，这一代是 ${String(
        DATA_GENERATION,
      )}。把它挑走（或把那一格改回 ${String(DATA_GENERATION)}）再来 —— 这一代不读它，也不替你换一份。`,
    );
  }

  if (!hadBytes) {
    // 盘上那份什么都没有（文件不在 / 0 字节）：没有版本可读、也没有历史可留，直接按这一版建。
    // 它旁边可能还留着上一位的边写日志 —— 三个一起清，不然新库会看到一段不属于自己的日志。
    ledger.push("盘上没有旧库（文件不在或 0 字节）：按这一版直接建");
    db.close();
    removeDatabaseFiles(file);
    db = new DatabaseSync(file);
  } else {
    const reading = schemaVersionOf(db);
    if (!reading.ok) {
      // 读不出版本 = 「这一份我没认出来」：**拒开**，不归档也不建空库。
      // 归档是给「上一版的形状」准备的处置，不能拿它接住一次读错（2026-12-17 那两次丢库就是这条路）
      ledger.push(`schema_version 读不出（${reading.why}）——拒开：不归档、不重建`);
      db.close();
      appendStoreLog(file, ledger);
      throw new Error(
        `「${file}」读不出库的形状版本：${reading.why}。这一份原样留着（不归档，也不建空库）` +
          `—— 先确认它是哪来的，再决定怎么办。`,
      );
    }
    ledger.push(`schema_version=${reading.version}（这一版要的是 ${SCHEMA_VERSION}）`);
    if (reading.version !== SCHEMA_VERSION) {
      // 先把边写日志并回主文件，残骸才是一份完整的库（坏到自己都读不出来的那一份就跳过他）
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch {
        // 读不出来的库本来也 checkpoint 不了：照旧改名留档，能救的是原文，不是它的完整性
      }
      db.close();
      const kept = archiveDatabase(file);
      archived = { file, archived: kept };
      ledger.push(`版本不同（${reading.version} ≠ ${SCHEMA_VERSION}）——归档为 ${kept}，建一份空库`);
      // 给开发者那一句：用户在通知域里看见的是同一件事（`databaseArchivedNotice`）
      log.warn(
        `Cannot use "${file}": database schema version ${reading.version} is not ${SCHEMA_VERSION}; ` +
          `archived as "${kept}" and created an empty one`,
      );
      db = new DatabaseSync(file);
    } else {
      ledger.push("版本一致，照用");
    }
  }
  // 外键默认不生效：这一条不开，删项目不会连带删它名下的会话，那些会话就成了指不到项目的孤儿
  db.exec("PRAGMA foreign_keys = ON");
  // 进程跑着的时候磁盘上会多出 -wal 与 -shm 两个文件，那是正常的；崩溃之后已提交的行还在
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(SCHEMA);
  // 两格各记一件事：`user_version` 是**数据的代**（与 `app/generation.ts` 同一个数），
  // `meta` 里那一格是库自己的**形状**版本（见 `SCHEMA_VERSION` 那一段）
  db.exec(`PRAGMA user_version = ${DATA_GENERATION}`);
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(SCHEMA_VERSION_KEY, String(SCHEMA_VERSION));
  ledger.push(`建表与版本完成：user_version=${DATA_GENERATION} schema_version=${SCHEMA_VERSION}`);
  appendStoreLog(file, ledger);
  return { db, archived };
}

/**
 * sqlite 那一份：行落在库里，重启之后还在。
 * 这里会出什么错：两个进程同时认同一个目录时，两边都会走上建行那一步，靠 `workspaces_cwd` 那条
 * 唯一索引只留一份 —— 后到的那个拿到约束错误，而不是安静的第二个真相。
 */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  /**
   * 打开时把旧格式那份留档了没有：`undefined` 就是没发生过（首次启动 / 版本已经一致）。
   * 由根在起来那一刻折成一条全局通知（`store/archived.ts` 的 `databaseArchivedNotice`）。
   */
  readonly archivedDatabase: ArchivedDatabase | undefined;
  /** 一次事务之内：嵌套的 BEGIN 一抛错，回滚会把外面那一段一起撤掉 */
  private inBatch = false;

  /** 收库文件路径；`:memory:` 也认，用例拿它省掉一次落盘 */
  /**
   * `log` 是那一格日志去处：库在根之前就开好了，所以它拿不到根，由装配方交一份（`AppDeps.log` 的
   * 那一份值）。换库这件事必须留下痕迹 —— 用户手里的会话全在不在了。
   */
  constructor(
    file: string,
    log: Log = stderrLog,
  ) {
    const opened = openSchema(file, log);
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

  readonly sessionTools: SessionToolsStore = {
    get: (sessionId) => {
      const value = jsonOfRow(
        this.db.prepare("SELECT payload FROM session_tools WHERE sessionId = ?").get(sessionId),
      );
      return value === undefined ? undefined : sessionToolsSchema.parse(value);
    },
    /** 一段会话只有一行：两份（`sent` / `told`）一起写 */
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
    /**
     * 同一个 id 反复写只换载荷，不动它在会话里的位置：`seq` 只在第一次落库时给。
     * `searchText` 与载荷一起换：流式那一条正文一直在长，索引跟着走 —— 换索引的那一步由
     * `session_messages_fts_after_update` 触发器做，这里只写这一列。
     */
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
      // `after` 那条认不出来时退回整段历史
      const from = typeof found === "number" ? found : -1;
      return this.payloadsBySession<MessageRow>("session_messages", sessionId, from);
    },
    /** `key` 在载荷里，不在真列上：它只在重投那一查用得上，而这一查本来就是一段会话之内的 */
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
    /**
     * 改挂：一句 `UPDATE session_messages SET sessionId = ?`，`seq` 与载荷（`createdAt` 在里面）一个字不动
     * —— 旧版换手就是这一句（`reference/.../modules/session/memory.ts:56-60`）。搬过去的那些行留着
     * 原来的 `seq`，而在存档那一段里它们本来就只有这些行，先后因此原样成立（`keep` 那几行不走，
     * 它们前面先写进去的那几行拿到的是 1 起算的 `seq`，所以合并之后先后仍然对）。
     */
    reassign: (fromSessionId, toSessionId, options) => {
      const kept = options?.keep ?? [];
      // 一条都不留时走原来那一句（不必拼一个空的 `NOT IN`）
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
    /** `id` 是全表主键：这一条删一行，不碰它后面的话；`seq` 也不重排（留个空档，相对次序照样准） */
    delete: (id) =>
      Number(this.db.prepare("DELETE FROM session_messages WHERE id = ?").run(id).changes) > 0,
    deleteBySession: (sessionId) => {
      this.db.prepare("DELETE FROM session_messages WHERE sessionId = ?").run(sessionId);
    },
  };

  readonly sessionInbox: SessionInboxStore = {
    /** 同一个 id 再插一次只换载荷，不换它在队列里的位置 */
    insert: (sessionId, entry) => {
      const id = idOfPayload(entry, "待取件", sessionId);
      this.db
        .prepare(
          `INSERT INTO session_inbox (id, sessionId, seq, payload)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM session_inbox WHERE sessionId = ?), ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(id, sessionId, sessionId, JSON.stringify(entry));
    },
    listBySession: (sessionId) => this.payloadsBySession<InboxEntry>("session_inbox", sessionId, -1),
    delete: (id) => {
      this.db.prepare("DELETE FROM session_inbox WHERE id = ?").run(id);
    },
    clear: (sessionId) => {
      const result = this.db.prepare("DELETE FROM session_inbox WHERE sessionId = ?").run(sessionId);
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
      this.db.prepare("DELETE FROM notices").run();
    },
    delete: (id) => {
      this.db.prepare("DELETE FROM notices WHERE id = ?").run(id);
    },
    clearBySession: (sessionId) => {
      this.db.prepare("DELETE FROM notices WHERE sessionId = ?").run(sessionId);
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

  /**
   * 搜索：与旧版同一套机制（`reference/agents/packages/host/src/modules/search/table.ts:62-137`）。
   * 正文那条关键词三字及以上走 `session_messages_fts`（trigram），更短的退回 `LIKE`；会话名只走 `LIKE`。
   *
   * 片段仍在 SQL 里截，算式与内存那一份的 `snippetOf` 是同一条：同一个关键词在两份存储上截出
   * 同一段字。排序也照旧版：正文按 `createdAt` 倒序、同一毫秒按会话内的 `seq` 倒序；会话置顶优先、
   * 再按 `createdAt` 倒序。
   */
  /**
   * 端点 / 文本模型 / 图片模型那三组实体（`TRD.md` §18.6）：`id` + 一整条载荷，列表按 `rowid`
   * （写入的先后）—— 与内存那一份的 Map 插入序同一个次序。
   *
   * 读回来不做 schema 解析：那一行是「一份 `config.json` 里那一整条的原样」，形状由读它的那一侧说。
   */
  readonly endpoints: EndpointsStore = {
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO endpoints (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    get: (id) => {
      const value = jsonOfRow(this.db.prepare("SELECT payload FROM endpoints WHERE id = ?").get(id));
      return value === undefined ? undefined : (value as EndpointRow);
    },
    list: () => this.plainRows<EndpointRow>("SELECT payload FROM endpoints ORDER BY rowid"),
    delete: (id) => this.db.prepare("DELETE FROM endpoints WHERE id = ?").run(id).changes > 0,
  };
  readonly models: ModelsStore = {
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO models (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    get: (id) => {
      const value = jsonOfRow(this.db.prepare("SELECT payload FROM models WHERE id = ?").get(id));
      return value === undefined ? undefined : (value as ModelRow);
    },
    list: () => this.plainRows<ModelRow>("SELECT payload FROM models ORDER BY rowid"),
    delete: (id) => this.db.prepare("DELETE FROM models WHERE id = ?").run(id).changes > 0,
  };
  readonly imageModels: ImageModelsStore = {
    put: (row) => {
      this.db
        .prepare(
          `INSERT INTO image_models (id, payload) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(row.id, JSON.stringify(row));
    },
    get: (id) => {
      const value = jsonOfRow(
        this.db.prepare("SELECT payload FROM image_models WHERE id = ?").get(id),
      );
      return value === undefined ? undefined : (value as ImageModelRow);
    },
    list: () => this.plainRows<ImageModelRow>("SELECT payload FROM image_models ORDER BY rowid"),
    delete: (id) =>
      this.db.prepare("DELETE FROM image_models WHERE id = ?").run(id).changes > 0,
  };

  readonly search: SearchStore = {
    messages: (keyword, scope, limit) => {
      const useFts = [...keyword].length >= TRIGRAM_MIN_LENGTH;
      const conditions: string[] = [];
      // 隐藏消息（注入的 cwd、交接断点）模型得看、但从不给人看；搜索结果里出现它们，
      // 用户会搜到一段自己从没见过的正文。
      conditions.push("m.hidden = 0");
      // 片段那两格先用掉，顺序与 SQL 里占位符的先后一致
      const params: string[] = [keyword, keyword];

      if (useFts) {
        conditions.push("session_messages_fts MATCH ?");
        // 整体加引号当短语：关键词里的符号就不会被当成 FTS 的查询语法
        params.push(`"${keyword.replace(/"/g, '""')}"`);
      } else {
        conditions.push("m.searchText LIKE ? ESCAPE '\\'");
        params.push(`%${escapeLike(keyword)}%`);
      }

      if (scope !== undefined && "sessionId" in scope) {
        conditions.push("m.sessionId = ?");
        params.push(scope.sessionId);
      } else if (scope !== undefined) {
        conditions.push("s.workspaceId = ?");
        params.push(scope.workspaceId);
      }

      const from = useFts
        ? "session_messages_fts JOIN session_messages m ON m.rowid = session_messages_fts.rowid"
        : "messages m";

      // 会话名在 `sessions` 上没有生成列，只能从它的 `payload` 里取；消息自己的字段则整列带回，
      // 不在 SQL 里拆（命中项要的就是那一条消息本体）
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

    /**
     * 按名字搜会话。名字在 `payload` 里，表上没有它的列：它不进索引，一条 `LIKE` 扫全表就是
     * 这个名字该有的规模。
     */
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
  /** 上面那三组实体的列表：载荷原样交回，不做 schema 解析（见那三组的注释） */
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

  /** 同上，装着一行凭证 */
  private credentialRows(sql: string, ...bind: string[]): CredentialRow[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => credentialRowSchema.parse(jsonOf(row)));
  }

  /**
   * 一段会话里 `seq` 大于 `afterSeq` 的那些条，按插入序。`session_messages` 与 `session_inbox` 两张表同形，
   * 表名只在这一个地方拼进来，不从外部带。
   * 载荷在这里不逐格验：这两组的形状由写它的那一拍保证，这里只是原样读回来。
   */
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
