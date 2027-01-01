import { readFileSync, rmSync } from "node:fs";
import { writeFileAtomicSync } from "../../app/atomic.js";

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
  writeFileAtomicSync(path, `${JSON.stringify(pin, null, 2)}\n`);
}

export function clearVersionPin(path: string): void {
  rmSync(path, { force: true });
}
