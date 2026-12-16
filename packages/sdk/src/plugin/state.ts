/**
 * 启停状态那一份（`TRD.md` §6.6）：`<这一代>/plugins.json`，宿主所有，一份数据根一份表。
 *
 * 表里只记**被停用的 `id`**：不在表里的、刚发现的一颗默认启用。停用是这个宿主状态文件里的一笔，
 * 不进 `settings.json`（设置那一域是静态登记表，被停用的插件根本没机会 `register` 它那一格），
 * 也不写进插件目录（那个目录是用户的）。
 *
 * 读不出来时**不抛**：交回一句为什么，由 `plugin/Plugins.ts` 按 fail-closed 处置 —— 一份坏的
 * 状态表不许把用户停用过的插件重新装上，宿主照常起来、文件一个字节不改。
 *
 * 这里会出什么错：把「读不出来」当成「表是空的」。那样一份写坏的文件就等于用户把所有插件重新启用了一遍，
 * 而日志上一个字都没有。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { describe } from "../app/document.js";
import type { StateProblem } from "./reason.js";

/**
 * 读回来的一份状态：坏文件不抛，交回「坏在哪」（渲染在交给界面的那一刻，`plugin/reason.ts`）。
 */
export type PluginStateReading =
  | { readonly ok: true; readonly disabled: readonly string[] }
  | { readonly ok: false; readonly problem: StateProblem };

/** 那份文件在盘上叫什么（`paths.pluginsFile`）：句子与形状都得说得出来 */
export async function readPluginState(file: string): Promise<PluginStateReading> {
  let text: string;
  try {
    text = await readFile(file, "utf-8");
  } catch (cause) {
    // 文件不在不是坏文件：一份全新的数据根就没有它，按空表（全部启用）算
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, disabled: [] };
    return { ok: false, problem: { key: "state-unreadable", file, why: describe(cause) } };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { ok: false, problem: { key: "state-not-json", file, why: describe(cause) } };
  }
  const disabled = disabledOf(parsed);
  if (disabled === undefined) return { ok: false, problem: { key: "state-wrong-shape", file } };
  return { ok: true, disabled };
}

/**
 * 写回一份（整份写，调用方把要留的 `id` 一起递进来 —— 不认识的 `id` 因此原样带回去）。
 *
 * 临时文件 + rename（与 `settings/file.ts` 同一手）：一份文件不留半份 —— 半份状态表就是一份读不出来
 * 的表，下一次启动就按 fail-closed 全部不装。
 */
export async function writePluginState(file: string, disabled: readonly string[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const text = `${JSON.stringify({ disabled: [...disabled] }, null, 2)}\n`;
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, text, "utf-8");
  await rename(temporary, file);
}

/**
 * 文件里那一份折成 `id` 列表：必须是对象、`disabled` 必须是一列字符串。
 *
 * 多出来的格不认也不拒（下一笔写回只有 `disabled` 那一格）；`disabled` 缺了或不是一列字符串就是形状不对
 * —— 那是「写坏了」，不是「没停用过」。
 */
function disabledOf(document: unknown): readonly string[] | undefined {
  if (typeof document !== "object" || document === null || Array.isArray(document))
    return undefined;
  const disabled = (document as Record<string, unknown>)["disabled"];
  if (!Array.isArray(disabled)) return undefined;
  if (!disabled.every((one) => typeof one === "string")) return undefined;
  return disabled as readonly string[];
}
