/** 遍历、搜索之前的两件事：基目录在不在，以及排除哪一批。 */
import { stat } from "node:fs/promises";

/**
 * 基目录正常时交回 `null`，不正常时交回一句能读懂的话。
 *
 * 没有这一层，`glob` 与 `find_text` 对不存在的目录只会安静地给出一个空结果，模型据此得出
 * 「这些文件不存在」「没有匹配」的错误结论；同场景下 `ls` 抛的是 `ENOENT`，几把工具对同一件事
 * 说法不一样，模型就会开始猜。
 */
export async function checkBaseDirectory(dir: string): Promise<string | null> {
  const stats = await stat(dir).catch(() => null);
  if (stats === null) return `Path does not exist: ${dir}`;
  if (!stats.isDirectory()) return `Not a directory: ${dir}`;
  return null;
}

/**
 * `exclude` 那一格：不给（或者不是数组）就是排掉 `node_modules`，给了一个空数组是「什么都不排」。
 * 三种情形要分得开 —— 模型传 `[]` 的意思通常是「别替我排任何东西」。
 */
export function excludePatterns(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return ["**/node_modules/**"];
  return value.filter((item): item is string => typeof item === "string");
}
