import type { ReasoningLevel } from "@ai-zen/agents-core";

import { foldRowCells, type RowCells } from "../../app/Rows.js";
import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";
import type { Permissions } from "./Permissions.js";

export interface AgentModelParams {
  readonly reasoning_level: ReasoningLevel | null;
}

export interface AgentDefinitionRow {
  readonly id: string;
  readonly model_id: string | null;
  readonly model_params: AgentModelParams;
  readonly permissions: Permissions;

  readonly ext: Record<string, unknown>;
}

export interface DefinitionWireCells {}

export type AgentDefinition = AgentDefinitionRow & DefinitionWireCells;

export function definitionExtOf(
  document: Record<string, unknown>,
  claims: readonly RowCells[],
  where: string,
  log: Log,
  t: Translator,
): Record<string, unknown> {
  const ext: Record<string, unknown> = {};
  for (const cells of claims) {
    if (cells.fileKey === undefined || cells.fromFile === undefined) continue;
    ext[cells.key] = cells.fromFile(valueAt(document, cells.fileKey), where, log, t);
  }
  return ext;
}

export function agentDefinitionWireRowOf(
  claims: readonly RowCells[],
  row: AgentDefinitionRow,
): AgentDefinition {
  return foldRowCells(claims, row) as unknown as AgentDefinition;
}

function valueAt(document: Record<string, unknown>, path: string): unknown {
  let value: unknown = document;
  for (const name of path.split(".")) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[name];
  }
  return value;
}
