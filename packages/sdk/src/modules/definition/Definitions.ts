import { readdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";

import type { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import { writeJsonFile } from "../config/bootstrap.js";
import { asRecord, describe, textOf } from "../../app/document.js";
import { ownGenerationProblem, stamped } from "../../app/generation.js";
import type { RowCells } from "../../app/Rows.js";
import { DENY_ALL, type Permissions, permissionsIn } from "./Permissions.js";
import { HostError } from "../../link/hostError.js";
import {
  type AgentDefinition,
  type AgentDefinitionRow,
  agentDefinitionWireRowOf,
  definitionExtOf,
} from "./records.js";

export type { AgentDefinition } from "./records.js";

export type DefinitionsDeps = Pick<App, "paths" | "log" | "rows">;

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isAgentId(id: string): boolean {
  return ID_PATTERN.test(id);
}

export interface AgentDefinitionRead {
  readonly definition: AgentDefinition;

  readonly messages: AgentNS.Message[];
}

export class Definitions {

  private entries = new Map<string, DefinitionEntry>();

  private unknownSaid = new Map<string, ReadonlySet<string>>();

  constructor(private readonly app: DefinitionsDeps) {}

  async load(): Promise<void> {
    const reads = await readDir(
      this.app.paths.agentsDir,
      this.app.rows.claims("definition"),
      this.app.log,
      this.unknownSaid,
    );
    const entries = new Map<string, DefinitionEntry>();
    for (const read of reads) entries.set(read.definition.id, read);
    this.entries = entries;
  }

  get(id: string): AgentDefinition | undefined {
    return this.entries.get(id)?.definition;
  }

  async refresh(id: string): Promise<AgentDefinitionRead | undefined> {

    if (!isAgentId(id)) return undefined;

    const read = await readOne(
      join(this.app.paths.agentsDir, `${id}.json`),
      this.app.rows.claims("definition"),
      this.app.log,
      true,
      this.unknownSaid,
    );
    if (read === undefined) {
      this.entries.delete(id);
      return undefined;
    }
    this.entries.set(id, read);
    return { definition: read.definition, messages: messagesCopyOf(read.document.messages) };
  }

  list(): AgentDefinition[] {
    return byFileName(this.entries).map(([, entry]) => entry.definition);
  }

  promptOf(id: string): AgentNS.Message[] {
    return messagesCopyOf(this.entries.get(id)?.document.messages);
  }

  document(id: string): Record<string, unknown> | undefined {
    const document = this.entries.get(id)?.document;
    return document === undefined ? undefined : copyOf(document);
  }

  documents(): Record<string, unknown>[] {
    return byFileName(this.entries).map(([, entry]) => copyOf(entry.document));
  }

  async write(id: string, document: Record<string, unknown>): Promise<Record<string, unknown>>;
  async write(id: string, document: undefined): Promise<undefined>;
  async write(
    id: string,
    document: Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown> | undefined> {
    if (!isAgentId(id)) {
      throw new HostError(
        "invalid-params",
        "agent-id-invalid",
        `「${id}」不能当助手定义的 id：id 同时是文件名（agents/<id>.json），只能有字母、数字、点、下划线与连字符，且不能用点、下划线、连字符开头`,
        { entity: "agentDefinition", agentDefinitionId: id },
      );
    }

    const file = join(this.app.paths.agentsDir, `${id}.json`);

    if (document === undefined) {

      await rm(file, { force: true });
      await this.load();
      return undefined;
    }

    if (textOf(document.id) !== id) {
      throw new HostError(
        "invalid-params",
        "agent-id-mismatch",
        `这一份定义自称「${String(document.id)}」，却写到了「${id}」这个文件名上：文件里的 id 与文件名是同一件事`,
        { entity: "agentDefinition", agentDefinitionId: id },
      );
    }

    const before = this.entries.get(id)?.document;
    if (before !== undefined && withoutUpdatedAt(before) === withoutUpdatedAt(document)) {
      return copyOf(before);
    }

    await writeJsonFile(file, stamped(document));
    await this.load();
    return this.document(id) ?? copyOf(document);
  }
}

interface DefinitionEntry {
  readonly definition: AgentDefinition;
  readonly document: Record<string, unknown>;
}

function byFileName<T>(rows: ReadonlyMap<string, T>): Array<[string, T]> {
  const fileName = (id: string): string => `${id}.json`;
  return [...rows.entries()].sort(([a], [b]) => {
    const left = fileName(a);
    const right = fileName(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

async function readDir(
  dir: string,
  claims: readonly RowCells[],
  log: Log,
  unknownSaid: Map<string, ReadonlySet<string>>,
): Promise<DefinitionEntry[]> {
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
    const read = await readOne(join(dir, name), claims, log, false, unknownSaid);
    if (read !== undefined) reads.push(read);
  }
  return reads;
}

async function readOne(
  file: string,
  claims: readonly RowCells[],
  log: Log,
  missingIsSilent = false,
  unknownSaid: Map<string, ReadonlySet<string>> = new Map(),
): Promise<DefinitionEntry | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (cause) {
    const silent = missingIsSilent && (cause as NodeJS.ErrnoException).code === "ENOENT";
    if (!silent) log.warn(`Cannot read agent definition "${file}": ${describe(cause)}`);
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    log.warn(`Cannot read agent definition "${file}": it is not a JSON object`);
    return undefined;
  }

  const raw = asRecord(parsed);

  const foreign = ownGenerationProblem(raw, file);
  if (foreign !== null) {
    log.warn(foreign);
    return undefined;
  }
  const name = basename(file, ".json");
  const self = textOf(raw.id);
  if (self !== undefined && self !== name) {
    log.warn(
      `Cannot read agent definition "${file}": it calls itself "${self}", while a definition's id is its file name "${name}" (agents/<id>.json)`,
    );
    return undefined;
  }
  const id = name;
  reportUnknownFields(raw, file, claims, log, unknownSaid);
  const row: AgentDefinitionRow = {
    id,
    modelId: textOf(raw.modelId) ?? null,
    permissions: permissionsOf(raw.permissions, `${file}`, log),

    ext: definitionExtOf(raw, claims, file, log),
  };
  return {
    definition: agentDefinitionWireRowOf(claims, row),

    document: { id, ...raw },
  };
}

function withoutUpdatedAt(document: Record<string, unknown>): string {
  const { updatedAt: _updatedAt, ...rest } = document;
  return JSON.stringify(rest);
}

function copyOf(document: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
}

function messagesCopyOf(value: unknown): AgentNS.Message[] {
  const messages = messagesOf(value);
  return messages.length === 0 ? [] : (JSON.parse(JSON.stringify(messages)) as AgentNS.Message[]);
}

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

function reportUnknownFields(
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

function permissionsOf(value: unknown, where: string, log: Log): Permissions {
  if (value === undefined || value === null) return DENY_ALL;
  return permissionsIn(value, where, log);
}

function messagesOf(value: unknown): AgentNS.Message[] {
  return Array.isArray(value) ? (value as AgentNS.Message[]) : [];
}
