/**
 * 文件里那一格读成一条线：非负有限数取整；没写就是调用方给的那个数（认领方自己那一格的缺省）；
 * 写了但不是非负数的同样落到那个数，并记一句。
 *
 * 一条读坏的线不许变成「没有线」—— 当成 0 会把每一轮都拒掉，当成无穷大等于把这条线拆了，两种都是
 * 从一份写错的文档里推出一个新策略。落到谁给的那个数、为什么是它，由调用方那一格说（`*_LINE`）。
 *
 * 为什么一个函数单独一份、两个认领方共用：交接线与防护线是同一件事的两个数，`guard` 那一颗本来就
 * `requires: ["handoff"]`（两条线怎么读只留一处，理由在 `plugins/guard/index.ts` 第 1 条）。两处各写
 * 一遍的话，一份写错的文档读出来是两个不同的数，而那种分叉不会报错。
 */
import type { Log } from "../../app/ports.js";

export function lineInFile(
  value: unknown,
  path: string,
  where: string,
  log: Log,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  log.warn(`Cannot read ${path} of "${where}": it is not a non-negative number, using ${fallback}`);
  return fallback;
}
