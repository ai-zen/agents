import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { Credentials } from "./Credentials.js";

export async function ensureLocalToken(credentials: Credentials, file: string): Promise<void> {
  const delivered = localToken(file);
  if (delivered !== "" && (await credentials.verify(delivered)) !== undefined) return;

  const { token } = await credentials.create("local");

  mkdirSync(dirname(file), { recursive: true });

  writeFileSync(file, `${token}\n`, { mode: 0o600 });
}

export function localToken(file: string): string {
  try {
    return readFileSync(file, "utf8").trim();
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw cause;
  }
}
