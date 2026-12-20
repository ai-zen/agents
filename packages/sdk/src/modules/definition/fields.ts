import type { AgentNS } from "@ai-zen/agents-core";

import { asRecord, textOf } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import type { RowCells } from "../../app/Rows.js";
import { DENY_ALL, type Permissions, permissionsIn } from "./Permissions.js";

const DEFINITION_FIELDS = [
  "id",
  "name",
  "description",
  "modelId",
  "permissions",
  "messages",
  "custom",
  "createdAt",
  "updatedAt",
  "version",
] as const;

export function reportUnknownFields(
  raw: Record<string, unknown>,
  file: string,
  claims: readonly RowCells[],
  log: Log,
  unknownSaid: Map<string, ReadonlySet<string>>,
): void {
  const known = new Set<string>([
    ...DEFINITION_FIELDS,
    ...claims
      .map((cells) => cells.fileKey?.split(".")[0])
      .filter((key): key is string => key !== undefined),
  ]);
  const keys = Object.keys(raw).filter((key) => !known.has(key));
  const previous = unknownSaid.get(file) ?? new Set<string>();
  for (const key of keys) {
    if (previous.has(key)) continue;
    log.warn(`Cannot read ${key} of "${file}": unknown field, ignored`);
  }
  unknownSaid.set(file, new Set(keys));
}

export function permissionsOf(value: unknown, where: string, log: Log): Permissions {
  if (value === undefined || value === null) return DENY_ALL;
  return permissionsIn(value, where, log);
}

export function messagesOf(value: unknown): AgentNS.Message[] {
  return Array.isArray(value) ? (value as AgentNS.Message[]) : [];
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
