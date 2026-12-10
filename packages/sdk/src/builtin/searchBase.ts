/** 遍历、搜索之前先看一眼基目录在不在。 */
import { stat } from "node:fs/promises";

/**
 * 基目录正常时交回 `null`，不正常时交回一句能读懂的话。
 *
 * 没有这一层，`glob` 对不存在的目录只会安静地给出一个空表，模型据此得出「这些文件不存在」的
 * 错误结论；同场景下 `ls` 抛的是 `ENOENT`，两把工具对同一件事说法不一样，模型就会开始猜。
 */
export async function checkBaseDirectory(dir: string): Promise<string | null> {
  const stats = await stat(dir).catch(() => null);
  if (stats === null) return `Path does not exist: ${dir}`;
  if (!stats.isDirectory()) return `Not a directory: ${dir}`;
  return null;
}
