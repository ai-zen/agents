import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentError } from "@ai-zen/agents-core";
import type { AgentNS } from "@ai-zen/agents-core";

import type { Clock } from "../../app/ports.js";

export interface CrashErrorCells {

  readonly code: string | null;

  readonly message: string | null;

  readonly message_id: string | null;
}

export interface CrashDumpInput {

  readonly dir: string;
  readonly session_id: string;
  readonly messages: readonly AgentNS.Message[];

  readonly error: Error | CrashErrorCells;
}

export async function writeCrashDump(input: CrashDumpInput, clock: Clock): Promise<string> {
  await mkdir(input.dir, { recursive: true });

  const file = join(input.dir, `${input.session_id.replace(/[^A-Za-z0-9._-]/g, "_")}-${clock.now()}.json`);
  const body = `${JSON.stringify(
    {
      captured_at: new Date().toISOString(),
      session_id: input.session_id,
      error: errorOf(input.error),
      messages: input.messages,
    },

    (_key, value) => (value instanceof Error ? plainError(value) : value),
    2,
  )}\n`;
  await writeFile(file, body, "utf8");
  return file;
}

function errorOf(error: CrashDumpInput["error"]): unknown {
  return error instanceof Error ? plainError(error) : error;
}

function plainError(error: Error): Record<string, unknown> {
  return {
    name: error.name,
    message: error.message,
    stack: error.stack ?? null,
    ...(error instanceof AgentError ? { code: error.code } : {}),
    ...(error.cause === undefined
      ? {}
      : { cause: error.cause instanceof Error ? plainError(error.cause) : String(error.cause) }),
  };
}
