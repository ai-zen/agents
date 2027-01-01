import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { Translator } from "../../app/translator/index.js";
import { DATA_GENERATION } from "../../app/generation.js";
import { migratingMarkerFile } from "../../app/paths.js";
import type { Log } from "../../app/ports.js";
import type { ArchivedDatabase } from "../../store/archived.js";
import { inTransaction, migrateSchema, MIGRATABLE_SCHEMA_VERSIONS } from "./migrate.js";
import { OPEN_MESSAGE_TEXTS } from "./openMessages.js";
import { SCHEMA, SCHEMA_VERSION, SCHEMA_VERSION_KEY } from "./schema.js";

const IN_MEMORY = ":memory:";

const DATABASE_SUFFIXES = ["", "-wal", "-shm"] as const;

const STORE_LOG = "store.log";

function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    const code = (cause as { code?: unknown }).code;
    return typeof code === "string" || typeof code === "number"
      ? `${cause.name}(${String(code)}): ${cause.message}`
      : `${cause.name}: ${cause.message}`;
  }
  return String(cause);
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

export function openSchema(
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
      t(OPEN_MESSAGE_TEXTS[0], {
        file,
        found: String(generation),
        wanted: String(DATA_GENERATION),
      }),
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
      throw new Error(t(OPEN_MESSAGE_TEXTS[1], { file, why: reading.why }));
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
          t(OPEN_MESSAGE_TEXTS[2], {
            file,
            version: reading.version,
            wanted: SCHEMA_VERSION,
            why,
            archived: kept,
          }),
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
        t(OPEN_MESSAGE_TEXTS[3], {
          file,
          version: reading.version,
          wanted: SCHEMA_VERSION,
          archived: kept,
        }),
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
    inTransaction(
      db,
      () => {
        if (!sameSchema) db.exec(SCHEMA);
        db.exec(`PRAGMA user_version = ${DATA_GENERATION}`);
        if (!sameSchema) {
          db.prepare(
            `INSERT INTO meta (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          ).run(SCHEMA_VERSION_KEY, String(SCHEMA_VERSION));
        }
      },
      "BEGIN",
    );
  }
  ledger.push(
    `建表与版本设置完成：user_version=${DATA_GENERATION} schema_version=${SCHEMA_VERSION}`,
  );
  appendStoreLog(file, ledger);
  return { db, archived };
}
