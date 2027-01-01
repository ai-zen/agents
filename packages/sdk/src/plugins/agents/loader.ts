import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { AgentNS, REASONING_LEVELS } from "@ai-zen/agents-core";
import type { ReasoningLevel } from "@ai-zen/agents-core";

import { writeJsonFile } from "../../app/bootstrap.js";
import { asRecord, describe, reportUnknownKeys, textOf } from "../../app/document.js";
import { ownGenerationProblem, stamped } from "../../app/generation.js";
import { migrateAgentDocument } from "../../app/legacy.js";
import type { Log } from "../../app/ports.js";
import type { RowCells } from "../../app/Rows.js";
import type { Translator } from "../../app/translator/index.js";
import { DENY_ALL, permissionsIn, type Permissions } from "./Permissions.js";
import type { AgentDefinition, AgentDefinitionRow, AgentModelParams } from "./records.js";

export interface DefinitionEntry {
  readonly file: string;
  readonly row: Omit<AgentDefinitionRow, "ext">;
  readonly document: Record<string, unknown>;

  folded?: { readonly claims: readonly RowCells[]; readonly definition: AgentDefinition };
}

export async function readDir(dir: string, log: Log, t: Translator): Promise<DefinitionEntry[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }

  const reads: DefinitionEntry[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    const read = await readOne(join(dir, name), log, t, false);
    if (read !== undefined) reads.push(read);
  }
  return reads;
}

export async function readOne(
  file: string,
  log: Log,
  t: Translator,
  missingIsSilent = false,
): Promise<DefinitionEntry | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (cause) {
    const silent = missingIsSilent && (cause as NodeJS.ErrnoException).code === "ENOENT";
    if (!silent)
      log.warn(
        t('Could not read agent definition "{file}": {why}', { file, why: describe(cause) }),
      );
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    log.warn(t('Could not read agent definition "{file}": it is not a JSON object', { file }));
    return undefined;
  }

  const raw = asRecord(parsed);

  const foreign = ownGenerationProblem(raw, file, t);
  if (foreign !== null) {
    log.warn(foreign);
    return undefined;
  }
  const migrated = migrateAgentDocument(raw);
  const document = migrated.value;
  if (migrated.changed) {
    try {
      await writeJsonFile(file, stamped(document));
    } catch (cause) {
      log.warn(
        t('Could not write back the migrated agent definition "{file}": {why}', {
          file,
          why: describe(cause),
        }),
      );
    }
  }
  const name = basename(file, ".json");
  const self = textOf(document.id);
  if (self !== undefined && self !== name) {
    log.warn(
      t(
        'Could not read agent definition "{file}": it calls itself "{self}", while a definition\'s id is its file name "{name}" (agents/<id>.json)',
        { file, self, name },
      ),
    );
    return undefined;
  }
  const id = name;
  return {
    file,
    row: {
      id,
      model_id: textOf(document.model_id) ?? null,
      model_params: modelParamsOf(document.model_params, file, log, t),
      permissions: permissionsOf(document.permissions, `${file}`, log, t),
    },
    document: { id, ...document },
  };
}

const DEFINITION_FIELDS = [
  "id",
  "name",
  "description",
  "model_id",
  "model_params",
  "permissions",
  "messages",
  "custom",
  "created_at",
  "updated_at",
  "version",
] as const;

export function reportUnknownFields(
  raw: Record<string, unknown>,
  file: string,
  claims: readonly RowCells[],
  log: Log,
  t: Translator,
  unknownSaid: Map<string, ReadonlySet<string>>,
): void {
  const known = new Set<string>([
    ...DEFINITION_FIELDS,
    ...claims
      .map((cells) => cells.fileKey?.split(".")[0])
      .filter((key): key is string => key !== undefined),
  ]);
  const keys = [
    ...Object.keys(raw).filter((key) => !known.has(key)),
    ...nestedModelParamsKeys(raw.model_params),
  ];
  unknownSaid.set(
    file,
    reportUnknownKeys(
      keys,
      unknownSaid.get(file),
      (key) => key,
      (key) =>
        log.warn(
          t('Cannot read {key} of agent definition "{file}": unknown field, ignored', {
            file,
            key,
          }),
        ),
    ),
  );
}

function nestedModelParamsKeys(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  return Object.keys(value)
    .filter((key) => key !== "reasoning_level")
    .map((key) => `model_params.${key}`);
}

function modelParamsOf(value: unknown, file: string, log: Log, t: Translator): AgentModelParams {
  if (value === undefined || value === null) return { reasoning_level: null };
  if (typeof value !== "object" || Array.isArray(value)) {
    log.warn(
      t(
        'Cannot use "model_params" of agent definition "{file}": it is not an object, so sessions under that definition have no default thinking level',
        { file },
      ),
    );
    return { reasoning_level: null };
  }
  const level = asRecord(value).reasoning_level;
  if (level === undefined || level === null) return { reasoning_level: null };
  if (typeof level !== "string" || !isReasoningLevel(level)) {
    log.warn(
      t(
        'Cannot read model_params.reasoning_level of agent definition "{file}": it was written as {wrote}, which is not a thinking level the kernel supports ({levels}), so that field has no effect',
        { file, wrote: wroteOf(level), levels: REASONING_LEVELS.join(t(", ")) },
      ),
    );
    return { reasoning_level: null };
  }
  return { reasoning_level: level };
}

export function isReasoningLevel(level: string): level is ReasoningLevel {
  return REASONING_LEVELS.some((known) => known === level);
}

export function wroteOf(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function permissionsOf(value: unknown, where: string, log: Log, t: Translator): Permissions {
  if (value === undefined || value === null) return DENY_ALL;
  return permissionsIn(value, where, log, t);
}
