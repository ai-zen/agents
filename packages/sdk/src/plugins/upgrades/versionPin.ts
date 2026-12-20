import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

export interface VersionPin {
  readonly version: string;
  readonly requestedAt: string;
}

const versionPinSchema = z.object({ version: z.string(), requestedAt: z.string() });

export function readVersionPin(path: string): VersionPin | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
  try {
    const parsed = versionPinSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {

    return undefined;
  }
}

export function writeVersionPin(path: string, pin: VersionPin): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(pin, null, 2)}\n`, "utf8");
  try {
    renameSync(temporary, path);
  } catch (cause) {
    rmSync(temporary, { force: true });
    throw cause;
  }
}

export function clearVersionPin(path: string): void {
  rmSync(path, { force: true });
}
