/**
 * 加载一颗插件的入口：`import()` 那一步是异步的，`install(app)` 仍是同步函数（`TRD.md` §6.1）。
 *
 * 为什么异步收在这一层：Node 的模块加载本质是异步的，而 `install` 不许出现「装完了没有」两个答案
 * （`Plugin.ts` 文件头）。所以先把每一颗的入口都取下来，再按依赖次序同步 `install`。
 *
 * 取什么：入口的默认导出 —— 要么就是那个 `install(app)` 函数，要么是一个带着 `install` 函数的对象。
 * `id` 与 `requires` 一律以目录名与 `plugin.json` 为准，不看模块里写了什么。
 *
 * 这里会出什么错：把「加载失败」当成「这一颗没有 install」继续往下走。语法错、顶层抛、入口文件
 * 根本不在 —— 三种都是这一颗装不上，交回一句为什么（带上是哪个文件、node 报的哪一句）。
 */
import { pathToFileURL } from "node:url";

import type { App } from "../app/App.js";
import { describe } from "../app/document.js";
import type { PluginCandidate } from "./discover.js";
import type { InstallProblem } from "./reason.js";

/** 取下来的一颗：`install` 是同步的，`id` / `requires` 来自目录名与清单 */
export interface LoadedPlugin {
  readonly id: string;
  readonly requires: readonly string[];
  readonly install: (app: App) => void;
}

export type LoadReading =
  | { readonly ok: true; readonly plugin: LoadedPlugin }
  | { readonly ok: false; readonly problem: InstallProblem };

export async function loadPlugin(candidate: PluginCandidate): Promise<LoadReading> {
  let module: unknown;
  try {
    module = await import(pathToFileURL(candidate.entryPath).href);
  } catch (cause) {
    return {
      ok: false,
      problem: { key: "entry-unloadable", entry: candidate.entryPath, why: describe(cause) },
    };
  }

  const exported = (module as { readonly default?: unknown } | null)?.default;
  const install = installOf(exported);
  if (install === undefined) {
    return { ok: false, problem: { key: "entry-not-install", entry: candidate.entryPath } };
  }
  return {
    ok: true,
    plugin: { id: candidate.id, requires: candidate.requires, install },
  };
}

/**
 * 默认导出里那一个 `install`。函数就是它自己；对象就取它那一格 `install`。
 * 其余（没有默认导出、`install` 不是函数）都是 `undefined` —— 「不是可用的 install」只有一种结论。
 */
function installOf(exported: unknown): ((app: App) => void) | undefined {
  if (typeof exported === "function") return exported as (app: App) => void;
  if (typeof exported !== "object" || exported === null) return undefined;
  const install = (exported as { readonly install?: unknown }).install;
  if (typeof install !== "function") return undefined;
  return (app: App) => {
    (install as (app: App) => void).call(exported, app);
  };
}
