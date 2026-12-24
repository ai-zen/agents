import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { parseJsonc, type JsoncNode } from "../settings/jsonc.js";

export interface ModelsFile {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

export interface ModelsDocumentRows {
  readonly endpoints: readonly Readonly<Record<string, unknown>>[];
  readonly textModels: readonly Readonly<Record<string, unknown>>[];
  readonly imageModels: readonly Readonly<Record<string, unknown>>[];
}

export const EMPTY_MODELS_ROWS: ModelsDocumentRows = {
  endpoints: [],
  textModels: [],
  imageModels: [],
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
      textModels: document.textModels,
      imageModels: document.imageModels,
    },
    null,
    2,
  )}\n`;
}

export async function writeModelsDocument(path: string, document: ModelsDocumentRows): Promise<void> {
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
  | { readonly ok: true; readonly rows: ModelsDocumentRows }
  | { readonly ok: false; readonly why: string };

export function parseModelsDocument(
  text: string,
  where: string,
  log: Log = { info: () => undefined, warn: () => undefined, error: () => undefined },
  t: Translator = passThrough,
): ModelsParse {
  if (text.trim() === "") return { ok: true, rows: EMPTY_MODELS_ROWS };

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

  return {
    ok: true,
    rows: {
      endpoints: rowsOf(parsed.root, "endpoints", where, log, t),
      textModels: rowsOf(parsed.root, "textModels", where, log, t),
      imageModels: rowsOf(parsed.root, "imageModels", where, log, t),
    },
  };
}

function rowsOf(
  root: JsoncNode,
  key: keyof ModelsDocumentRows,
  where: string,
  log: Log,
  t: Translator,
): readonly Readonly<Record<string, unknown>>[] {
  const member = root.members.find((one) => one.key === key);
  if (member === undefined) return [];
  if (member.value.kind !== "array") {
    log.warn(
      t("无法使用「{file}」中的 {key}：该字段必须是数组，已忽略（写入的是 {kind}）", {
        file: where,
        key,
        kind: member.value.kind,
      }),
    );
    return [];
  }
  return member.value.elements.map((element) => {
    const value = nodeValue(element);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  });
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
