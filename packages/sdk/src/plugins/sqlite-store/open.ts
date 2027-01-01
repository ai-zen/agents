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
      return { ok: false, why: `no ${SCHEMA_VERSION_KEY} row in the meta table` };
    }
    const version = Number(row.value);
    if (!Number.isFinite(version)) {
      return {
        ok: false,
        why: `the value of ${SCHEMA_VERSION_KEY} in the meta table is not a number: ${JSON.stringify(row.value)}`,
      };
    }
    return { ok: true, version };
  } catch (cause) {
    return { ok: false, why: `reading the meta table failed: ${describeCause(cause)}` };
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

  const ledger: string[] = [`open "${file}" (${bytes} bytes on disk)`];

  let generation: number | undefined;
  try {
    generation = userVersionOf(db);
  } catch (cause) {
    generation = undefined;
    ledger.push(`could not read user_version: ${describeCause(cause)}`);
  }
  ledger.push(`user_version=${String(generation)} (this version wants ${String(DATA_GENERATION)})`);
  if (generation !== undefined && generation !== 0 && generation !== DATA_GENERATION) {
    ledger.push(
      `refusing to open: user_version ${String(generation)} does not match this version (not archived, not recreated)`,
    );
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
    ledger.push(
      "no old database on disk (file missing or 0 bytes): creating it at the current version",
    );
    db.close();
    removeDatabaseFiles(file);
    db = new DatabaseSync(file);
  } else {
    const reading = schemaVersionOf(db);
    if (!reading.ok) {
      ledger.push(
        `could not read schema_version (${reading.why}) — refusing to open: not archived, not recreated`,
      );
      db.close();
      appendStoreLog(file, ledger);
      throw new Error(t(OPEN_MESSAGE_TEXTS[1], { file, why: reading.why }));
    }
    ledger.push(`schema_version=${reading.version} (this version wants ${SCHEMA_VERSION})`);
    if (MIGRATABLE_SCHEMA_VERSIONS.includes(reading.version)) {
      const marker = noteMigrating(file, reading.version, SCHEMA_VERSION);
      try {
        const report = migrateSchema(db, SCHEMA, reading.version, SCHEMA_VERSION);
        const counts = Object.entries(report.tables)
          .map(([table, count]) => `${table}=${count}`)
          .join(" / ");
        ledger.push(
          `migrated from schema_version=${reading.version} to ${SCHEMA_VERSION}: ${counts}`,
        );
      } catch (cause) {
        const why = describeCause(cause);
        ledger.push(
          `migrating from schema_version=${reading.version} to ${SCHEMA_VERSION} failed: ${why} — archiving the old database and creating an empty one`,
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
      ledger.push(
        `different version (${reading.version} ≠ ${SCHEMA_VERSION}) — archived as ${kept} and created an empty database`,
      );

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
      ledger.push("same version, using it as is");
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
    `tables and version set: user_version=${DATA_GENERATION} schema_version=${SCHEMA_VERSION}`,
  );
  appendStoreLog(file, ledger);
  return { db, archived };
}
