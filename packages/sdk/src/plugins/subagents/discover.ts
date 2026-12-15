/**
 * 读一层子代理目录：`*.json` 一份一条，读得出来且带 `function` 的就是一条可被委派的子代理。
 *
 * 坏文件跳过并记一句 —— 一个坏文件不该让整张名单读不出来，但静默跳过会让「我明明放了文件」变成
 * 一个查不出原因的现象（旧版同一处：`subagents/discover.ts` 的 `logger.warn`）。
 *
 * 扫哪几个目录由调用方给（`SubAgentSource`）：项目那一层是 `<cwd>/.agents/sub-agents`，数据根那一层是它
 * 自己扫的 `<数据根>/sub-agents`。`<数据根>/agents` 不在这一路上 —— 那个目录只有定义表读盘
 * （`Definitions`），带 `function` 的那几份由 `SubAgentSource` 从它交出来的文档里认（判据仍是
 * `subAgentOf`）。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import type { RowCells } from "../../app/Rows.js";
import { subAgentOf, type SubAgent } from "./SubAgent.js";

export async function scanSubAgentDir(
  dirs: readonly string[],
  claims: readonly RowCells[],
  log: Log,
): Promise<readonly SubAgent[]> {
  const subs: SubAgent[] = [];
  for (const dir of dirs) subs.push(...(await scanOneDir(dir, claims, log)));
  return subs;
}

async function scanOneDir(
  dir: string,
  claims: readonly RowCells[],
  log: Log,
): Promise<readonly SubAgent[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (cause) {
    // 目录不在是正常情形：绝大多数项目没有自己的子代理
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    log.warn(`Cannot read sub-agent directory "${dir}": ${describe(cause)}`);
    return [];
  }

  const subs: SubAgent[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    const file = join(dir, name);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(file, "utf8"));
    } catch (cause) {
      log.warn(`Cannot read sub-agent "${file}": ${describe(cause)}; skipped`);
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      log.warn(`Cannot read sub-agent "${file}": it is not a JSON object; skipped`);
      continue;
    }
    const sub = subAgentOf(parsed as Record<string, unknown>, file, log, claims);
    if (sub !== null) subs.push(sub);
  }
  return subs;
}
