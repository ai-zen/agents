import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { BORROWED_CODES, BOUNDARY_CODES, HOST_ERROR_CODES, SECOND_CATEGORY_OF } from "./errors.js";

const SRC_ROOT = fileURLToPath(new URL("../", import.meta.url));

async function sourceFiles(dir: string = SRC_ROOT): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await sourceFiles(full)));
      continue;
    }
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
    files.push(full);
  }
  return files;
}

async function throwsOf(): Promise<{ file: string; category: string; code: string }[]> {
  const found: { file: string; category: string; code: string }[] = [];
  for (const file of await sourceFiles()) {
    const text = withoutComments(await readFile(file, "utf8"));
    for (const match of text.matchAll(/new HostError\(\s*"([^"\\]+)",\s*"([^"\\]+)"/g)) {
      found.push({
        file: file.slice(SRC_ROOT.length),
        category: match[1]!,
        code: match[2]!,
      });
    }
  }
  return found;
}

function withoutComments(text: string): string {
  let out = "";
  let at = 0;
  while (at < text.length) {
    const char = text[at]!;
    if (char === "/" && text[at + 1] === "/") {
      while (at < text.length && text[at] !== "\n") at += 1;
      continue;
    }
    if (char === "/" && text[at + 1] === "*") {
      at += 2;
      while (at < text.length && !(text[at] === "*" && text[at + 1] === "/")) at += 1;
      at += 2;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {

      out += char;
      at += 1;
      while (at < text.length && text[at] !== char) {
        if (text[at] === "\\") {
          out += text[at];
          at += 1;
        }
        out += text[at];
        at += 1;
      }
      out += text[at] ?? "";
      at += 1;
      continue;
    }
    out += char;
    at += 1;
  }
  return out;
}

const THROWS = await throwsOf();

function categoriesOf(code: string): string[] {
  const business = HOST_ERROR_CODES as Record<string, string | undefined>;
  const boundary = BOUNDARY_CODES as Record<string, string | undefined>;
  const declared = business[code] ?? boundary[code];
  const second = (SECOND_CATEGORY_OF as Record<string, string | undefined>)[code];
  return [declared, second].filter((category) => category !== undefined);
}

describe("码表守卫", () => {
  it("扫得到抛点：这一份不是空扫", () => {

    expect(THROWS.length).toBeGreaterThan(100);
  });

  it("每一处抛出的码都在表里，分类与表里写的一致", () => {
    const wrong = THROWS.flatMap(({ file, category, code }) => {
      const allowed = categoriesOf(code);
      if (allowed.length === 0) return [`${file}：码「${code}」不在码表上`];
      if (allowed.includes(category)) return [];
      return [`${file}：「${code}」在表上是 ${allowed.join(" / ")}，这里写的是 ${category}`];
    });
    expect(wrong).toEqual([]);
  });

  it("表里没有源码中一次都没用到的码", () => {
    const used = new Set(THROWS.map(({ code }) => code));
    const borrowed = new Set<string>(BORROWED_CODES);
    const orphans = Object.keys(HOST_ERROR_CODES).filter(
      (code) => !used.has(code) && !borrowed.has(code),
    );
    expect(orphans).toEqual([]);
  });

  it("`SECOND_CATEGORY_OF` 那两处都真的在源码里：第二个分类与第一个都在用", () => {
    const pairs = new Set(THROWS.map(({ category, code }) => `${category}|${code}`));
    const stale = Object.entries(SECOND_CATEGORY_OF).flatMap(([code, second]) => {
      const declared = (HOST_ERROR_CODES as Record<string, string>)[code]!;
      const missing: string[] = [];
      if (!pairs.has(`${declared}|${code}`)) missing.push(`「${code}」没有一处是 ${declared}`);
      if (!pairs.has(`${second}|${code}`)) missing.push(`「${code}」没有一处是 ${second}`);
      return missing;
    });
    expect(stale).toEqual([]);
  });

  it("借来的那几个码没有字面量抛点：它们的来路只有 `internalError` 一处", () => {
    const borrowed = new Set<string>(BORROWED_CODES);
    const literal = THROWS.filter(({ code }) => borrowed.has(code)).map(
      ({ file, code }) => `${file}：${code}`,
    );
    expect(literal).toEqual([]);

    expect(BORROWED_CODES.filter((code) => !(code in HOST_ERROR_CODES))).toEqual([]);
  });

  it("边界那两档不在业务码表上：来路不同，分开放", () => {
    const both = Object.keys(BOUNDARY_CODES).filter((code) => code in HOST_ERROR_CODES);
    expect(both).toEqual([]);
  });
});
