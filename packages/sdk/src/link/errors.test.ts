/**
 * 码表守卫：三条机械检查，替代「靠人眼睛对着 107 处抛点数码字」。
 *
 * 码表（`./errors.ts`）是跨线业务码的唯一声明，而抛点散在整个 `src/` 里。这个设计刻意的代价是两类错误
 * 编译期发现不了：
 *
 *   1. 新写一处 `new HostError("分类", "码", …)`，码是表上没有的 —— 这一处会红（`HostError` 的 `code`
 *      收的是表上的键），但**分类**写错不会红：类型那一层只管码在不在表里，管不到「这个码配哪一档」；
 *   2. 表上留着一条谁也不产生的码（某一处改了码之后留下的那一条）—— 客户端按它分支的那一段永远进不去，
 *      而读表的人以为它还在用。
 *
 * 第三条盯的是第二类，第一条同时盯住「表里写的分类与源码写的一致」。
 *
 * 为什么要扫源码而不是手写一张清单：手写的那一份与实在的那一份迟早不一样，而这正是要防的那件事。
 * 为什么只扫 `src/`：别的包抛的 `HostError` 由类型挡住（码不在表里编不过），而「表里没有孤儿」这件事
 * 只有本包这一份源码说得清。
 *
 * 与 `i18n/dict-guard.test.ts` 是同一套写法（扫源码、比对集合、红在用例上而不是用户身上）。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { BORROWED_CODES, BOUNDARY_CODES, HOST_ERROR_CODES, SECOND_CATEGORY_OF } from "./errors.js";

/** 源码根（`src/`）：`../` 把文件名那一格退掉，于是落在 `src/` 上 */
const SRC_ROOT = fileURLToPath(new URL("../", import.meta.url));

/** `src/` 下所有 `.ts`，跳过用例自己（用例里会造合成的码，它们不是产生点） */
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

/**
 * 源码里每一处 `new HostError("分类", "码"`：分类与码两个实参都是字面量的那些。
 *
 * 跨行的那一处（分类与码分在两行）也认得出。`internalError` 那一处取不到：它的第二个实参是变量
 * （`AgentError.code`），不在这一份里 —— 那几个码的来路由 `BORROWED_CODES` 说，由第四条盯。
 *
 * 先把注释挖掉再匹配：文件头与别的注释里写着这一句当例子（`new HostError("分类", "码", …)` 那一段），
 * 不挖就会被当成一处真的抛点，报一个不存在的码。
 */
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

/**
 * 挖掉注释，字符串原样留着：只认那两种注释写法，正则字面量里出现斜杠的写法这一份认不出 —— 本仓的
 * `src/` 那几处正则（`i18n` 与守卫自己）里没有这种，真出现了也只是漏掉或不认一处注释，前一种会在
 * 「表里有孤儿码」那一条上红出来，不会静默。
 */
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
      // 字符串原样搬过去：里面有 `//`（比如一个 url）也不当注释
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

/** 表上这个码的每一档分类：业务码表或边界那两个之一，加上可能有的第二个（`SECOND_CATEGORY_OF`） */
function categoriesOf(code: string): string[] {
  const business = HOST_ERROR_CODES as Record<string, string | undefined>;
  const boundary = BOUNDARY_CODES as Record<string, string | undefined>;
  const declared = business[code] ?? boundary[code];
  const second = (SECOND_CATEGORY_OF as Record<string, string | undefined>)[code];
  return [declared, second].filter((category) => category !== undefined);
}

describe("码表守卫", () => {
  it("扫得到抛点：这一份不是空扫", () => {
    // 挖注释那一步写坏了的话，下面几条都会空着通过 —— 这里先钉一个下限（今天 106 处，只增不减）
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
    // 这一份自己也别写漏了：每一个借来的码都必须在表上（`Partial` 之外的那一半由这里钉）
    expect(BORROWED_CODES.filter((code) => !(code in HOST_ERROR_CODES))).toEqual([]);
  });

  it("边界那两档不在业务码表上：来路不同，分开放", () => {
    const both = Object.keys(BOUNDARY_CODES).filter((code) => code in HOST_ERROR_CODES);
    expect(both).toEqual([]);
  });
});
