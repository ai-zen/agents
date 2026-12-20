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
