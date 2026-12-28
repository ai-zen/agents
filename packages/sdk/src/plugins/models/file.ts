import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { Log } from "../../app/ports.js";
import {
  ENDPOINT_CAPABILITIES_LEGACY_KEYS,
  ENDPOINT_LEGACY_KEYS,
  IMAGE_MODEL_LEGACY_KEYS,
  isRecord,
  renameLegacyKeys,
  TEXT_MODEL_LEGACY_KEYS,
  type MigratedRecord,
} from "../../app/legacy.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { parseJsonc, type JsoncNode } from "../settings/jsonc.js";

export interface ModelsFile {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

export interface ModelsDocumentRows {
  readonly endpoints: readonly Readonly<Record<string, unknown>>[];
  readonly text_models: readonly Readonly<Record<string, unknown>>[];
  readonly image_models: readonly Readonly<Record<string, unknown>>[];
}

export const EMPTY_MODELS_ROWS: ModelsDocumentRows = {
  endpoints: [],
  text_models: [],
  image_models: [],
};

export function modelsFileAt(path: string): ModelsFile {
  return {
    async read(): Promise<string> {
      try {
        return await readFile(path, "utf-8");
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw cause;
      }
    },
    async write(text: string): Promise<void> {
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(temporary, text, { encoding: "utf-8", mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, path);
    },
  };
}

export function modelsDocumentText(document: ModelsDocumentRows): string {
  return `${JSON.stringify(
    {
      endpoints: document.endpoints,
      text_models: document.text_models,
      image_models: document.image_models,
    },
    null,
    2,
  )}\n`;
}

export async function writeModelsDocument(
  path: string,
  document: ModelsDocumentRows,
): Promise<void> {
  await modelsFileAt(path).write(modelsDocumentText(document));
}

export function writeModelsDocumentSync(path: string, document: ModelsDocumentRows): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, modelsDocumentText(document), { encoding: "utf-8", mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

export type ModelsParse =
  | { readonly ok: true; readonly rows: ModelsDocumentRows; readonly legacy: boolean }
  | { readonly ok: false; readonly why: string };

export function migrateModelsRows(rows: ModelsDocumentRows): {
  readonly rows: ModelsDocumentRows;
  readonly changed: boolean;
} {
  let changed = false;

  const migrateGroup = (
    list: readonly Readonly<Record<string, unknown>>[],
    migrate: (row: Readonly<Record<string, unknown>>) => MigratedRecord,
  ): readonly Readonly<Record<string, unknown>>[] => {
    let groupChanged = false;
    const out = list.map((row) => {
      const migrated = migrate(row);
      if (!migrated.changed) return row;
      groupChanged = true;
      return migrated.value;
    });
    if (groupChanged) changed = true;
    return groupChanged ? out : list;
  };

  const endpoints = migrateGroup(rows.endpoints, migrateEndpointRow);
  const text_models = migrateGroup(rows.text_models, migrateTextModelRow);
  const image_models = migrateGroup(rows.image_models, migrateImageModelRow);
  return {
    rows: changed ? { endpoints, text_models, image_models } : rows,
    changed,
  };
}

function migrateEndpointRow(row: Readonly<Record<string, unknown>>): MigratedRecord {
  const top = renameLegacyKeys(row, ENDPOINT_LEGACY_KEYS);
  let value = top.value;
  let changed = top.changed;
  if (isRecord(value.capabilities)) {
    const capabilities = renameLegacyKeys(value.capabilities, ENDPOINT_CAPABILITIES_LEGACY_KEYS);
    if (capabilities.changed) {
      value = { ...value, capabilities: capabilities.value };
      changed = true;
    }
  }
  return { value, changed };
}

function migrateTextModelRow(row: Readonly<Record<string, unknown>>): MigratedRecord {
  return renameLegacyKeys(row, TEXT_MODEL_LEGACY_KEYS);
}

function migrateImageModelRow(row: Readonly<Record<string, unknown>>): MigratedRecord {
  return renameLegacyKeys(row, IMAGE_MODEL_LEGACY_KEYS);
}

export function parseModelsDocument(
  text: string,
  where: string,
  log: Log = { info: () => undefined, warn: () => undefined, error: () => undefined },
  t: Translator = passThrough,
): ModelsParse {
  if (text.trim() === "") return { ok: true, rows: EMPTY_MODELS_ROWS, legacy: false };

  const parsed = parseJsonc(text);
  if (!parsed.ok) {
    const { source, params, line, column } = parsed.error;
    return {
      ok: false,
      why: t("无法读取「{file}」：{why}（第 {line} 行、第 {column} 列）", {
        file: where,
        why: t(source, params),
        line,
        column,
      }),
    };
  }
  if (parsed.root.kind !== "object") {
    return {
      ok: false,
      why: t("无法读取「{file}」：该文档是 {kind}，不是 JSON 对象", {
        file: where,
        kind: parsed.root.kind,
      }),
    };
  }

  const endpoints = rowsOf(parsed.root, "endpoints", undefined, where, log, t);
  const text_models = rowsOf(parsed.root, "text_models", "textModels", where, log, t);
  const image_models = rowsOf(parsed.root, "image_models", "imageModels", where, log, t);
  const migrated = migrateModelsRows({
    endpoints: endpoints.rows,
    text_models: text_models.rows,
    image_models: image_models.rows,
  });
  return {
    ok: true,
    rows: migrated.rows,
    legacy: endpoints.legacy || text_models.legacy || image_models.legacy || migrated.changed,
  };
}

function rowsOf(
  root: JsoncNode,
  key: keyof ModelsDocumentRows,
  legacyKey: string | undefined,
  where: string,
  log: Log,
  t: Translator,
): { readonly rows: readonly Readonly<Record<string, unknown>>[]; readonly legacy: boolean } {
  const member = root.members.find((one) => one.key === key);
  const legacyMember =
    member === undefined && legacyKey !== undefined
      ? root.members.find((one) => one.key === legacyKey)
      : undefined;
  const found = member ?? legacyMember;
  if (found === undefined) return { rows: [], legacy: false };
  const officialKey = legacyMember === undefined ? key : legacyKey;
  const legacy = legacyMember !== undefined;
  if (found.value.kind !== "array") {
    log.warn(
      t("无法使用「{file}」中的 {key}：该字段必须是数组，已忽略（写入的是 {kind}）", {
        file: where,
        key: officialKey ?? key,
        kind: found.value.kind,
      }),
    );
    return { rows: [], legacy: false };
  }
  return {
    rows: found.value.elements.map((element) => {
      const value = nodeValue(element);
      return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    }),
    legacy,
  };
}

function nodeValue(node: JsoncNode): unknown {
  if (node.kind === "object") {
    const value: Record<string, unknown> = {};
    for (const member of node.members) value[member.key] = nodeValue(member.value);
    return value;
  }
  if (node.kind === "array") return node.elements.map(nodeValue);
  return node.value;
}
