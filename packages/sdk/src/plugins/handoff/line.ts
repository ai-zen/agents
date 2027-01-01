import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";

export function lineInFile(
  value: unknown,
  path: string,
  where: string,
  log: Log,
  fallback: number,
  t: Translator,
): number {
  if (value === undefined) return fallback;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  log.warn(
    t('Could not read {path} of "{where}": it is not a non-negative number; using {fallback}', {
      path,
      where,
      fallback,
    }),
  );
  return fallback;
}
