import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { describe } from "../../app/document.js";
import type { StateProblem } from "./reason.js";

export type PluginStateReading =
  | { readonly ok: true; readonly disabled: readonly string[] }
  | { readonly ok: false; readonly problem: StateProblem };

export async function readPluginState(file: string): Promise<PluginStateReading> {
  let text: string;
  try {
    text = await readFile(file, "utf-8");
  } catch (cause) {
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

export async function writePluginState(file: string, disabled: readonly string[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const text = `${JSON.stringify({ disabled: [...disabled] }, null, 2)}\n`;
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, text, "utf-8");
  await rename(temporary, file);
}

function disabledOf(document: unknown): readonly string[] | undefined {
  if (typeof document !== "object" || document === null || Array.isArray(document))
    return undefined;
  const disabled = (document as Record<string, unknown>)["disabled"];
  if (!Array.isArray(disabled)) return undefined;
  if (!disabled.every((one) => typeof one === "string")) return undefined;
  return disabled as readonly string[];
}
