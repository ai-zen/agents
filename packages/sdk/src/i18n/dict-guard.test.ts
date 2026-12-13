/**
 * 词典守卫：两条机械检查，替代「靠人眼睛核对」。
 *
 * 这一域的键就是中文原文（`en.ts` 的键 = 产生处那句字面量），缺译文时回落到原文。这个设计刻意的代价
 * 是两类错误编译期发现不了，而且都不报错：
 *
 *   1. 字面量改了半个字（`的AgentDefinition` → `的 AgentDefinition`）→ 英文界面上那一条直接显示
 *      中文，谁也不觉得那是 bug；
 *   2. 词典里多出一条没人用得到的译文（行为改掉之后留下的那一句）→ 读词典的人以为它还在用。
 *
 * 旧版吃过这两口（`reference/agents/packages/host/src/modules/i18n/dict-guard.test.ts:1-16`：
 * 一次清点里 8 条键漂移、10 条孤儿），所以把这两条放进用例里 —— 改字面量或加 `t()` 时红的是用例，
 * 不是用户。
 *
 * 与旧版那一份的差别只有一处：字面量那个正则的下限从两个字符放到一个。本词典收了两个标点键
 * （`；` 与 `。`，见 `en.ts` 最后那一段），一个字符的字面量也要能被认出来。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { en } from "./en.js";

/** 源码根（`src/`）：这一域自己那一层的字面量不是产生点，扫的时候跳过 */
const SRC_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const I18N_DIR = fileURLToPath(new URL("./", import.meta.url));

/** `src/` 下所有 `.ts`（跳过用例与 `i18n/` 自己） */
async function sourceFiles(dir: string = SRC_ROOT): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (`${full}/` === I18N_DIR) continue;
      files.push(...(await sourceFiles(full)));
      continue;
    }
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
    files.push(full);
  }
  return files;
}

/** 源码里 `t("…")` / `` t(`…`) `` 的字面量（跨行拼接、带 `${}` 的那种取不到：本仓的键都是单行定值） */
function literalsOf(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)+)"/g)) found.push(match[1]!);
  for (const match of text.matchAll(/\bt\(\s*`((?:[^`\\$]|\\.)+)`/g)) found.push(match[1]!);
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

  it("每句包了 t() 的中文都有译文：英文界面下不该冒出中文", () => {
    const keys = new Set(Object.keys(en));
    const missing = [
      ...new Set(SOURCE_LITERALS.filter((literal) => /[\u4e00-\u9fa5]/.test(literal))),
    ].filter((literal) => !keys.has(literal));
    expect(missing).toEqual([]);
  });
});
