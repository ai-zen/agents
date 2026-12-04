/**
 * 词典守卫：两条机械检查，替代「靠人眼睛核对」。
 *
 * 宿主的键就是中文原文（`en.ts` 的键 = 产生处那句字面量），缺译文时回落到原文。这个设计刻意的
 * 代价是两类错误编译期发现不了，而且都不报错：
 *
 *   1. 字面量改了半个字（`的AgentDefinition` → `的 AgentDefinition`）→ 英文界面上那一条直接
 *      显示中文，谁也不觉得那是 bug；
 *   2. 词典里多出一条没人用得到的译文（行为改掉之后留下的那一句）→ 读词典的人以为它还在用。
 *
 * 实测两类都发生过：一次清点里 8 条键漂移、10 条孤儿。所以放在这里，改字面量或加 `t()` 时红的
 * 是用例，不是用户。
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { en } from "./en.js";

/** 源码根（`src/`） */
const SRC_ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** 词典自己那一层：它的字面量不是产生点 */
const I18N_DIR = join(SRC_ROOT, "modules", "i18n");

/** `src/` 下所有 `.ts`（跳过测试与 `i18n/` 自己） */
async function sourceFiles(dir: string = SRC_ROOT): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === I18N_DIR) continue;
      files.push(...(await sourceFiles(full)));
      continue;
    }
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
    files.push(full);
  }
  return files;
}

/** 源码里 `t("…")` / `` t(`…`) `` 的字面量（跨行拼接的那种取不到，宿主的键都是单行） */
function literalsOf(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\bt\(\s*"((?:[^"\\]|\\.){2,})"/g)) found.push(match[1]!);
  for (const match of text.matchAll(/\bt\(\s*`((?:[^`\\$]|\\.){2,})`/g)) found.push(match[1]!);
  return found.map((literal) => literal.replace(/\\"/g, '"'));
}

const SOURCE_LITERALS = (
  await Promise.all(
    (await sourceFiles()).map(async (file) => literalsOf(await readFile(file, "utf8"))),
  )
).flat();

describe("词典守卫", () => {
  it("每条译文都有产生点：字面量与键逐字相同，不许漂", () => {
    const used = new Set(SOURCE_LITERALS);
    const orphans = Object.keys(en).filter((key) => !used.has(key));
    expect(orphans).toEqual([]);
  });

  it("每句用户可见的中文都有译文：英文界面下不该冒出中文", () => {
    const keys = new Set(Object.keys(en));
    const missing = [
      ...new Set(SOURCE_LITERALS.filter((literal) => /[\u4e00-\u9fa5]/.test(literal))),
    ].filter((literal) => !keys.has(literal));
    expect(missing).toEqual([]);
  });
});
