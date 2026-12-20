import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { MIN_KEY_LENGTH, hostIdSchema } from "@ai-zen/agents-relay/protocol";

export function hostIdProblem(value: string): string | null {
  if (hostIdSchema.safeParse(value).success) return null;
  return `Cannot use this relay id: it must be 1-64 characters of A-Z a-z 0-9 _ - (got "${value}")`;
}

export function relayKeyProblem(value: string): string | null {
  if (value.trim().length >= MIN_KEY_LENGTH) return null;
  return `Cannot use this relay key: it must be at least ${MIN_KEY_LENGTH} characters`;
}

function readTrimmed(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim();
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
}

function writeLine(file: string, value: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${value}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    renameSync(temporary, file);
  } catch (cause) {
    rmSync(temporary, { force: true });
    throw cause;
  }
}

export function readOrCreateHostId(file: string): string {
  const existing = readTrimmed(file);
  if (existing !== undefined && existing !== "") {
    const problem = hostIdProblem(existing);
    if (problem !== null) throw new Error(`${problem} in "${file}"`);
    return existing;
  }
  const hostId = randomBytes(12).toString("hex");
  writeLine(file, hostId);
  return hostId;
}

export function readRelayKey(file: string): string {
  const key = readTrimmed(file);
  if (key === undefined || key === "") {
    throw new Error(`Cannot read the relay key: "${file}" holds none`);
  }
  return key;
}
