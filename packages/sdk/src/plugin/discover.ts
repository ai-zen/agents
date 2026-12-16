/**
 * 发现：扫一层插件目录，把「能往下装的那几颗」与「已经坏掉的」分开交回来（`TRD.md` §6.6）。
 *
 * 一层，没有第二处来路：`<这一代>/plugins/` 下**每一个子目录**就是一颗插件候选，目录名就是它的 `id`。
 * 目录下直接放的文件不算（一个插件一个目录，不是单文件）；没有这个目录时按「一颗都没有」算，**不建它**
 * —— 空数据根起一遍宿主，盘上不该因此多出一个空目录。
 *
 * 坏掉的那些不抛：`{ id, reason }` 混在候选里交回去，由 `plugin/Plugins.ts` 记成 `failed` 行并点名。
 * 一颗清单写坏的插件不许把别颗的发现也带倒。
 *
 * 顺序：按 `id` 排（字典序），不靠 `readdir` 回来的偶然次序 —— 装配的次序因此是确定的，同层谁先装
 * 在每台机器上一样。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe } from "../app/document.js";
import { entryPathOf, readManifest } from "./manifest.js";
import type { InstallProblem } from "./reason.js";

/** 一颗能往下装的那一颗：清单读通了，入口在哪儿也定了 */
export interface PluginCandidate {
  readonly id: string;
  /** 插件自己的目录（`<pluginsDir>/<id>`）：清单、入口与它自带的 `node_modules` 都在它下面 */
  readonly dir: string;
  /** 入口模块的绝对路径（`import()` 要的那一格） */
  readonly entryPath: string;
  readonly requires: readonly string[];
}

/** 一颗在这一步就坏掉的：清单读不出来、形状不对、`entry` 出界、清单里的 `id` 与目录名不一致 */
export interface DiscoveryFailure {
  readonly id: string;
  readonly problem: InstallProblem;
}

export interface Discovery {
  readonly candidates: readonly PluginCandidate[];
  readonly failures: readonly DiscoveryFailure[];
}

/** 扫一层。`dir` 是 `paths.pluginsDir` */
export async function discoverPlugins(dir: string): Promise<Discovery> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (cause) {
    // 目录不在是正常答案（没装过用户插件的宿主），别的错（读不了那个目录）照旧往上抛：
    // 那是数据根坏在前一层，不是某颗插件坏
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { candidates: [], failures: [] };
    throw cause;
  }

  const candidates: PluginCandidate[] = [];
  const failures: DiscoveryFailure[] = [];
  // 只认子目录：直接放在这一层的文件与符号链接都不是候选（`withFileTypes` 的 isDirectory 对
  // 两者都是假）。它们被忽略 —— 这一层是宿主的装配面，不是用户的杂物抽屉
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(byName);

  for (const id of dirs) {
    const pluginDir = join(dir, id);
    const manifestFile = join(pluginDir, "plugin.json");
    let text: string;
    try {
      text = await readFile(manifestFile, "utf-8");
    } catch (cause) {
      failures.push({
        id,
        problem:
          (cause as NodeJS.ErrnoException).code === "ENOENT"
            ? { key: "manifest-missing" }
            : { key: "manifest-unreadable", file: manifestFile, why: describe(cause) },
      });
      continue;
    }

    let document: unknown;
    try {
      document = JSON.parse(text);
    } catch (cause) {
      failures.push({
        id,
        problem: { key: "manifest-not-json", file: manifestFile, why: describe(cause) },
      });
      continue;
    }

    const reading = readManifest(id, pluginDir, document);
    if (!reading.ok) {
      failures.push({ id, problem: reading.problem });
      continue;
    }
    candidates.push({
      id,
      dir: pluginDir,
      entryPath: entryPathOf(pluginDir, reading.manifest),
      requires: reading.manifest.requires,
    });
  }

  return { candidates, failures };
}

/** 字典序：`<` 比 `localeCompare` 更可预期（前者不随语言环境变，后者会） */
function byName(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
