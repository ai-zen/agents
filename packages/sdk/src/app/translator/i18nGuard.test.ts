import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { zh } from "./zh.js";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));

const SCANNED_DIRS = [
  "packages/sdk/src",
  "packages/host/src",
  "packages/core/src",
  "packages/relay/src",
];

const SKIPPED_FILES = new Set([
  "packages/sdk/src/app/translator/zh.ts",
  "packages/sdk/src/app/legacyLabels.ts",
]);

const CJK = /[\u3400-\u9fff]/;

interface Occurrence {
  readonly file: string;
  readonly text: string;
}

interface LiteralKey {
  readonly file: string;
  readonly key: string;
}

interface ScannedString {
  readonly kind: "string" | "template";
  readonly raw: string;
  readonly start: number;
  readonly translated: boolean;
}

function scanSource(code: string): { strings: ScannedString[]; codeCjk: string[] } {
  const strings: ScannedString[] = [];
  const codeCjk = new Set<string>();
  let i = 0;

  const isIdentChar = (c: string | undefined): boolean => c !== undefined && /[\w$]/.test(c);
  const prevSignificant = (pos: number): number => {
    let j = pos - 1;
    while (j >= 0 && /\s/.test(code[j]!)) j--;
    return j;
  };
  const regexAllowed = (pos: number): boolean => {
    const j = prevSignificant(pos);
    if (j < 0) return true;
    const ch = code[j]!;
    if ("(=:[,!&|?{};+*%^~-".includes(ch)) return true;
    if (!isIdentChar(ch)) return false;
    let k = j;
    while (k >= 0 && isIdentChar(code[k])) k--;
    return [
      "return",
      "case",
      "throw",
      "typeof",
      "void",
      "delete",
      "in",
      "of",
      "new",
      "else",
      "do",
      "yield",
      "await",
    ].includes(code.slice(k + 1, j + 1));
  };
  const translationArg = (start: number): boolean => {
    const tail = code.slice(Math.max(0, start - 240), start);
    return (
      /\bt\s*\(\s*$/.test(tail) ||
      (/(?:translatorAt|say)\s*\(/.test(tail) && /\)\s*\(\s*$/.test(tail))
    );
  };
  const record = (raw: string, start: number, kind: "string" | "template"): void => {
    if (CJK.test(raw)) strings.push({ kind, raw, start, translated: translationArg(start) });
  };
  const recordCodeCjk = (): void => {
    const lineStart = code.lastIndexOf("\n", i) + 1;
    const lineEnd = code.indexOf("\n", i);
    codeCjk.add(code.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).trim());
    i++;
  };
  const skipLineComment = (): void => {
    i += 2;
    while (i < code.length && code[i] !== "\n") i++;
  };
  const skipBlockComment = (): void => {
    i += 2;
    while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) i++;
    i += 2;
  };

  const scanString = (quote: string): void => {
    const start = i;
    i++;
    let raw = "";
    while (i < code.length) {
      const ch = code[i]!;
      if (ch === "\\") {
        raw += ch + (code[i + 1] ?? "");
        i += 2;
        continue;
      }
      if (ch === quote) {
        i++;
        break;
      }
      raw += ch;
      i++;
    }
    record(raw, start, "string");
  };

  const scanRegex = (): boolean => {
    let j = i + 1;
    let inClass = false;
    while (j < code.length) {
      const ch = code[j]!;
      if (ch === "\n") return false;
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) {
        j++;
        while (j < code.length && /[a-z]/i.test(code[j]!)) j++;
        i = j;
        return true;
      }
      j++;
    }
    return false;
  };

  const scanUntilBrace = (): void => {
    let depth = 1;
    while (i < code.length && depth > 0) {
      const ch = code[i]!;
      if (ch === "/" && code[i + 1] === "/") {
        skipLineComment();
        continue;
      }
      if (ch === "/" && code[i + 1] === "*") {
        skipBlockComment();
        continue;
      }
      if (ch === "'" || ch === '"') {
        scanString(ch);
        continue;
      }
      if (ch === "`") {
        scanTemplate();
        continue;
      }
      if (ch === "/" && regexAllowed(i) && scanRegex()) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          i++;
          return;
        }
      } else if (CJK.test(ch)) {
        recordCodeCjk();
        continue;
      }
      i++;
    }
  };

  const scanTemplate = (): void => {
    const start = i;
    i++;
    let raw = "";
    let literalText = "";
    while (i < code.length) {
      const ch = code[i]!;
      if (ch === "\\") {
        const escaped = ch + (code[i + 1] ?? "");
        raw += escaped;
        literalText += escaped;
        i += 2;
        continue;
      }
      if (ch === "`") {
        i++;
        break;
      }
      if (ch === "$" && code[i + 1] === "{") {
        const innerStart = i + 2;
        i += 2;
        scanUntilBrace();
        raw += "${" + code.slice(innerStart, i);
        continue;
      }
      raw += ch;
      literalText += ch;
      i++;
    }
    if (CJK.test(literalText)) {
      strings.push({ kind: "template", raw, start, translated: translationArg(start) });
    }
  };

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "/" && code[i + 1] === "/") {
      skipLineComment();
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      skipBlockComment();
      continue;
    }
    if (ch === "'" || ch === '"') {
      scanString(ch);
      continue;
    }
    if (ch === "`") {
      scanTemplate();
      continue;
    }
    if (ch === "/" && regexAllowed(i) && scanRegex()) continue;
    if (CJK.test(ch)) {
      recordCodeCjk();
      continue;
    }
    i++;
  }

  return { strings, codeCjk: [...codeCjk] };
}

function decodeString(raw: string): string {
  return raw.replace(
    /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g,
    (_, escape: string) => {
      if (escape.startsWith("u{")) return String.fromCodePoint(parseInt(escape.slice(2, -1), 16));
      if (escape.startsWith("u") && escape.length === 5) {
        return String.fromCharCode(parseInt(escape.slice(1), 16));
      }
      if (escape.startsWith("x") && escape.length === 3) {
        return String.fromCharCode(parseInt(escape.slice(1), 16));
      }
      const simple: Record<string, string> = {
        n: "\n",
        r: "\r",
        t: "\t",
        b: "\b",
        f: "\f",
        v: "\v",
        "0": "\0",
      };
      return simple[escape] ?? escape;
    },
  );
}

async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "dist", "docs", "test", "test-support"].includes(entry.name)) continue;
      out.push(...(await sourceFiles(path)));
      continue;
    }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
    const rel = relative(ROOT, path).split("\\").join("/");
    if (SKIPPED_FILES.has(rel)) continue;
    out.push(path);
  }
  return out;
}

async function scanAll(): Promise<{ raw: Occurrence[]; literalKeys: LiteralKey[] }> {
  const raw: Occurrence[] = [];
  const literalKeys: LiteralKey[] = [];
  for (const dir of SCANNED_DIRS) {
    for (const file of await sourceFiles(join(ROOT, dir))) {
      const rel = relative(ROOT, file).split("\\").join("/");
      const { strings, codeCjk } = scanSource(await readFile(file, "utf8"));
      for (const entry of strings) {
        if (!entry.translated) {
          raw.push({ file: rel, text: entry.raw });
          continue;
        }
        if (entry.kind === "string") literalKeys.push({ file: rel, key: decodeString(entry.raw) });
        else if (!entry.raw.includes("${")) {
          literalKeys.push({ file: rel, key: decodeString(entry.raw) });
        }
      }
      for (const line of codeCjk) raw.push({ file: rel, text: `code:${line}` });
    }
  }
  return { raw, literalKeys };
}

function placeholdersOf(template: string): string {
  return [...template.matchAll(/\{(\w+)\}/g)]
    .map((match) => match[1]!)
    .sort()
    .join(",");
}

describe("i18n 守卫", () => {
  it("翻译表：源串是英文、中文译文互不重复、占位符与源串一致", () => {
    expect(Object.keys(zh).filter((source) => CJK.test(source))).toEqual([]);

    const placeholderMismatches = Object.entries(zh)
      .filter(([source, chinese]) => placeholdersOf(source) !== placeholdersOf(chinese))
      .map(([source]) => source);
    expect(placeholderMismatches).toEqual([]);

    const seen = new Map<string, string>();
    const duplicateTranslations: string[] = [];
    for (const [source, chinese] of Object.entries(zh)) {
      const before = seen.get(chinese);
      if (before !== undefined) duplicateTranslations.push(`${chinese}: ${before} / ${source}`);
      else seen.set(chinese, source);
      if (chinese === "") duplicateTranslations.push(`${source}: empty translation`);
    }
    expect(duplicateTranslations).toEqual([]);
  });

  it("生产源码里没有裸中文", async () => {
    const { raw } = await scanAll();
    expect(raw.map((item) => `${item.file} :: ${item.text}`)).toEqual([]);
  });

  it("字面量 t() 的源串在中文表里有译文，占位符一致", async () => {
    const { literalKeys } = await scanAll();
    const missing: LiteralKey[] = [];
    const placeholderMismatches: string[] = [];
    for (const { file, key } of literalKeys) {
      const translation = Object.hasOwn(zh, key) ? zh[key] : undefined;
      if (translation === undefined) {
        missing.push({ file, key });
        continue;
      }
      if (placeholdersOf(key) !== placeholdersOf(translation)) {
        placeholderMismatches.push(`${file} :: ${key}`);
      }
    }
    expect(placeholderMismatches).toEqual([]);
    expect(missing.map((item) => `${item.file} :: ${item.key}`)).toEqual([]);
  });
});
