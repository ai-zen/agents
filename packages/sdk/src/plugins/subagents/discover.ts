/**
 * 读一层子代理目录：`*.json` 一份一条，读得出来且带 `function` 的就是一条可被委派的子代理。
 *
 * 坏文件跳过并记一句 —— 一个坏文件不该让整张名单读不出来，但静默跳过会让「我明明放了文件」变成
 * 一个查不出原因的现象（旧版同一处：`subagents/discover.ts` 的 `logger.warn`）。
 *
 * 扫哪几个目录由调用方给（`SubAgentSource`）：项目那一层是 `<cwd>/.agents/sub-agents`，数据根那一层是它
 * 自己扫的 `<数据根>/v2/sub-agents`。`<数据根>/v2/agents` 不在这一路上 —— 那个目录只有定义表读盘
 * （`Definitions`），带 `function` 的那几份由 `SubAgentSource` 从它交出来的文档里认（判据仍是
 * `subAgentOf`）。
 *
 * `"version"` 那一格两档判（`app/generation.ts` 的同一句话：**缺省 = 手写的 → 宽容；写明了不是这一代
 * → 拒**）：
 *
 * - {@link SubAgentGeneration} 的 `own`（数据根那一层）：只由这一代写，缺了也是别人放进来的 → 拒读；
 * - `shared`（项目那一层）：`.agents/` 是几个工具共用的约定目录、人写为主 → 缺那一格照读，写明了
 *   别的代数才拒。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe } from "../../app/document.js";
import { ownGenerationProblem, sharedGenerationProblem } from "../../app/generation.js";
import type { Log } from "../../app/ports.js";
import type { RowCells } from "../../app/Rows.js";
import { reportUnknownFields } from "../../definition/fields.js";
import { subAgentOf, type SubAgent } from "./SubAgent.js";

/**
 * 这一层目录里的文件归谁管：`own` = 数据根这一代自己的（`<数据根>/v2/sub-agents`），
 * `shared` = 项目里那几层共用的（`<项目>/.agents/sub-agents`）。两档对 `version` 那一格的判据不同，
 * 见文件头。
 */
export type SubAgentGeneration = "own" | "shared";

export async function scanSubAgentDir(
  dirs: readonly string[],
  claims: readonly RowCells[],
  log: Log,
  generation: SubAgentGeneration,
  /** 上一趟点过名的未知格（按文件，`definition/fields.ts` 的 `reportUnknownFields`）：同一个格不重复说 */
  unknownSaid: Map<string, ReadonlySet<string>>,
): Promise<readonly SubAgent[]> {
  const subs: SubAgent[] = [];
  for (const dir of dirs) subs.push(...(await scanOneDir(dir, claims, log, generation, unknownSaid)));
  return subs;
}

async function scanOneDir(
  dir: string,
  claims: readonly RowCells[],
  log: Log,
  generation: SubAgentGeneration,
  unknownSaid: Map<string, ReadonlySet<string>>,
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
    // 不是这一代的 → 拒读、跳过（两档：数据根那一层缺了也算别人放进来的，项目那一层只有写明了
    // 别的代数才拒）。与「读不出来」同一个出口，但句子说的是另一件事（`app/generation.ts`）
    const document = parsed as Record<string, unknown>;
    const foreign = generation === "own" ? ownGenerationProblem(document, file) : sharedGenerationProblem(document, file);
    if (foreign !== null) {
      log.warn(foreign);
      continue;
    }
    // 这一份里谁也不认的格：不删、不改写，但点名一句（与助手定义那一份同一个机制、同一句形状，
    // `definition/fields.ts` 的 `reportUnknownFields`）
    reportUnknownFields(document, file, claims, log, unknownSaid);
    const sub = subAgentOf(parsed as Record<string, unknown>, file, log, claims);
    if (sub !== null) subs.push(sub);
  }
  return subs;
}