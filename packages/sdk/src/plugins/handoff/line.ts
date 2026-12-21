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
  log.warn(`无法读取「${where}」的 ${path}：它不是非负数，改用 ${fallback}`);
  return fallback;
}
