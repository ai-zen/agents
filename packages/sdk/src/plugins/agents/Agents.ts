import { rm } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, REASONING_LEVELS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { writeJsonFile } from "../../app/bootstrap.js";
import { asRecord, textOf } from "../../app/document.js";
import { stamped } from "../../app/generation.js";
import type { RowCells } from "../../app/Rows.js";
import { HostError } from "../../app/errors.js";
import { translatedLog, type Translator } from "../../app/translator/index.js";
import { listModels } from "../models/catalog.js";
import { reloadDefinition } from "./reload.js";
import {
  type AgentDefinition,
  type AgentDefinitionRow,
  agentDefinitionWireRowOf,
  definitionExtOf,
} from "./records.js";
import { DENY_ALL, dimensionSchema, type Permissions, permissionsIn } from "./Permissions.js";
import {
  reportUnknownFields,
  readDir,
  readOne,
  isReasoningLevel,
  wroteOf,
  type DefinitionEntry,
} from "./loader.js";

export type { AgentDefinition } from "./records.js";

export type AgentsDeps = Pick<
  App,
  | "paths"
  | "log"
  | "rows"
  | "seed"
  | "models"
  | "settings"
  | "workspaces"
  | "sessions"
  | "notices"
  | "events"
  | "translator"
  | "agents"
>;

interface PendingDefinition {
  readonly id: string;
  readonly document: Record<string, unknown>;
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isAgentId(id: string): boolean {
  return ID_PATTERN.test(id);
}

export interface AgentDefinitionRead {
  readonly definition: AgentDefinition;

  readonly messages: AgentNS.Message[];
}

export class Agents {
  private entries = new Map<string, DefinitionEntry>();

  private unknownSaid = new Map<string, ReadonlySet<string>>();

  constructor(private readonly app: AgentsDeps) {}

  async load(): Promise<void> {
    const reads = await readDir(this.app.paths.agentsDir, this.app.log, this.app.translator.t);
    const entries = new Map<string, DefinitionEntry>();
    for (const read of reads) entries.set(read.row.id, read);
    this.entries = entries;
  }

  get(id: string): AgentDefinition | undefined {
    const entry = this.entries.get(id);
    return entry === undefined ? undefined : this.definitionOf(entry, this.claims());
  }

  async refresh(id: string): Promise<AgentDefinitionRead | undefined> {
    if (!isAgentId(id)) return undefined;

    const read = await readOne(
      join(this.app.paths.agentsDir, `${id}.json`),
      this.app.log,
      this.app.translator.t,
      true,
    );
    if (read === undefined) {
      this.entries.delete(id);
      return undefined;
    }
    this.entries.set(id, read);
    return {
      definition: this.definitionOf(read, this.claims()),
      messages: messagesCopyOf(read.document.messages),
    };
  }

  list(): AgentDefinition[] {
    const claims = this.claims();
    return byFileName(this.entries).map(([, entry]) => this.definitionOf(entry, claims));
  }

  private claims(): readonly RowCells[] {
    return this.app.rows.claims("agent");
  }

  private definitionOf(entry: DefinitionEntry, claims: readonly RowCells[]): AgentDefinition {
    const folded = entry.folded;
    if (folded !== undefined && sameCells(folded.claims, claims)) return folded.definition;

    const { file, row, document } = entry;
    reportUnknownFields(
      document,
      file,
      claims,
      this.app.log,
      this.app.translator.t,
      this.unknownSaid,
    );
    const definition = agentDefinitionWireRowOf(claims, {
      ...row,
      ext: definitionExtOf(
        document,
        claims,
        file,
        translatedLog(this.app.log, this.app.translator.t),
      ),
    });
    entry.folded = { claims, definition };
    return definition;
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
    assertAgentId(id, this.app.translator.t);

    const file = join(this.app.paths.agentsDir, `${id}.json`);

    if (document === undefined) {
      await rm(file, { force: true });
      await this.load();
      return undefined;
    }

    if (textOf(document.id) !== id) {
      throw new HostError(
        "agent-id-mismatch",
        this.app.translator.t(
          'The id inside the definition is "{given}" while the file name is "{id}": the id in the file must match the file name',
          { given: String(document.id), id },
        ),
        { entity: "agent", agent_id: id },
      );
    }

    const before = this.entries.get(id)?.document;
    if (
      before !== undefined &&
      withoutKeys(before, ["updated_at"]) === withoutKeys(document, ["updated_at"])
    ) {
      return copyOf(before);
    }

    await writeJsonFile(file, stamped(document));
    await this.load();
    return this.document(id) ?? copyOf(document);
  }

  documentOrThrow(id: string): Record<string, unknown> {
    const document = this.document(id);
    if (document === undefined) throw agentMissing(id, this.app.translator.t);
    return document;
  }

  toAdd(definition: Record<string, unknown>): PendingDefinition {
    const now = new Date().toISOString();

    const document = this.validated({
      ...definition,
      created_at: now,
      updated_at: now,
      custom: true,
    });
    const id = textOf(document.id) ?? "";

    if (this.document(id) !== undefined) {
      throw new HostError(
        "agent-exists",
        this.app.translator.t(
          'An agent definition with id "{id}" already exists: use update to change it',
          { id },
        ),
        { entity: "agent", agent_id: id },
      );
    }
    return { id, document };
  }

  private toUpdate(id: string, change: Record<string, unknown>): PendingDefinition {
    const current = this.documentOrThrow(id);

    const patch: Record<string, unknown> = { ...change };
    if ("id" in patch) {
      if (textOf(patch.id) !== id) {
        throw agentIdImmutable(id, patch.id, this.app.translator.t);
      }

      delete patch.id;
    }

    const merged: Record<string, unknown> = { ...current, ...patch, id };
    const next = this.validated({
      ...merged,
      custom: true,
      updated_at: new Date().toISOString(),
    });

    if (
      withoutKeys(merged, ["created_at", "updated_at"]) ===
      withoutKeys(current, ["created_at", "updated_at"])
    )
      return { id, document: current };
    return { id, document: next };
  }

  private toReset(id: string): PendingDefinition {
    const factory = this.app.seed.agents.find((one) => one.id === id);
    if (factory === undefined) throw agentNotInCatalog(id, this.app.translator.t);

    const current = this.document(id);
    const now = new Date().toISOString();
    return {
      id,
      document: {
        ...factory,

        custom: false,

        created_at: textOf(current?.created_at) ?? now,
        updated_at: now,
      },
    };
  }

  async create(definition: Record<string, unknown>): Promise<Record<string, unknown>> {
    return await this.rewritten(this.toAdd(definition), undefined);
  }

  async update(
    agent_id: string,
    change: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const before = this.documentOrThrow(agent_id);
    return await this.rewritten(this.toUpdate(agent_id, change), before);
  }

  async remove(agent_id: string): Promise<void> {
    this.documentOrThrow(agent_id);
    await this.write(agent_id, undefined);
    await this.clearDefaultAgent(agent_id);
  }

  async reset(agent_id: string): Promise<Record<string, unknown>> {
    const pending = this.toReset(agent_id);
    const before = this.document(agent_id);
    return await this.rewritten(pending, before);
  }

  private async clearDefaultAgent(agent_id: string): Promise<void> {
    if (this.app.settings.default_agent === agent_id)
      await this.app.settings.reset("default_agent");
    for (const workspace of await this.app.workspaces.list()) {
      const scope = await this.app.settings.forCwd(workspace.cwd);
      if (scope.default_agent === agent_id) await scope.reset("default_agent");
    }
  }

  private async rewritten(
    pending: PendingDefinition,
    before: Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown>> {
    const document = await this.write(pending.id, pending.document);
    if (before === undefined || JSON.stringify(document) !== JSON.stringify(before)) {
      await reloadDefinition(this.app, pending.id);
    }
    return document;
  }

  private validated(document: Record<string, unknown>): Record<string, unknown> {
    const t = this.app.translator.t;
    const id = assertAgentId(document.id, t);
    assertSystemMessage(document, id, t);
    assertPermissions(document, id, t);
    assertModelParams(document, id, t);
    assertModelExists(document, id, this.app, t);

    for (const cells of this.app.rows.claims("agent")) {
      cells.checkFile?.(document, t);
    }

    return document;
  }
}

function assertSystemMessage(document: Record<string, unknown>, id: string, t: Translator): void {
  if (
    !Array.isArray(document.messages) ||
    !document.messages.some((message) => asRecord(message).role === AgentNS.Role.System)
  ) {
    throw new HostError(
      "agent-system-message-missing",
      t(
        'The template of agent definition "{id}" needs at least one message whose role is system: without it the definition has no system prompt',
        { id },
      ),
      { entity: "agent", agent_id: id },
    );
  }
}

function assertPermissions(document: Record<string, unknown>, id: string, t: Translator): void {
  if (document.permissions === undefined || document.permissions === null) return;
  const permissions = asRecord(document.permissions);
  for (const dimension of dimensionSchema.options) {
    const cell = permissions[dimension];
    if (cell === undefined) continue;

    const rule = asRecord(cell);
    const allow = rule.allow;
    const deny = rule.deny;

    if ((allow === undefined) === (deny === undefined)) {
      throw new HostError(
        "agent-permission-ambiguous",
        t(
          'The {dimension} permission of agent definition "{id}" must be either { allow: [...] } or { deny: [...] }: never both and never neither',
          { id, dimension },
        ),
        { entity: "agent", agent_id: id, dimension },
      );
    }

    const names = allow ?? deny;
    if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
      throw new HostError(
        "agent-permission-names",
        t(
          'The {dimension} permission of agent definition "{id}" must be a list of names (an array of strings)',
          { id, dimension },
        ),
        { entity: "agent", agent_id: id, dimension },
      );
    }
  }
}

function assertModelParams(document: Record<string, unknown>, id: string, t: Translator): void {
  if (document.model_params === undefined) return;
  if (
    document.model_params === null ||
    typeof document.model_params !== "object" ||
    Array.isArray(document.model_params)
  ) {
    throw new HostError(
      "agent-model-params-invalid",
      t('The model_params of agent definition "{id}" must be an object', { id }),
      { entity: "agent", agent_id: id, field: "model_params" },
    );
  }
  const params = asRecord(document.model_params);
  if (params.reasoning_level === undefined) return;
  const level = params.reasoning_level;
  if (typeof level !== "string" || !isReasoningLevel(level)) {
    throw new HostError(
      "agent-model-params-invalid",
      t(
        'The model_params.reasoning_level of agent definition "{id}" must be one of {levels}; it was written as {wrote}',
        {
          id,
          levels: REASONING_LEVELS.join("、"),
          wrote: wroteOf(level),
        },
      ),
      {
        entity: "agent",
        agent_id: id,
        field: "model_params.reasoning_level",
        value: level,
      },
    );
  }
}

function assertModelExists(
  document: Record<string, unknown>,
  id: string,
  app: Pick<App, "agents" | "models">,
  t: Translator,
): void {
  const model_id = textOf(document.model_id);
  if (model_id !== undefined && !listModels(app).some((row) => textOf(row.id) === model_id)) {
    throw new HostError(
      "agent-model-missing",
      t('The configuration has no model with id "{model_id}"', { model_id }),
      {
        entity: "model",
        model_id,
      },
    );
  }
}

function sameCells(left: readonly RowCells[], right: readonly RowCells[]): boolean {
  return left.length === right.length && left.every((one, at) => one === right[at]);
}

function byFileName<T>(rows: ReadonlyMap<string, T>): Array<[string, T]> {
  const fileName = (id: string): string => `${id}.json`;
  return [...rows.entries()].sort(([a], [b]) => {
    const left = fileName(a);
    const right = fileName(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function withoutKeys(document: Record<string, unknown>, keys: readonly string[]): string {
  const rest = { ...document };
  for (const key of keys) delete rest[key];
  return JSON.stringify(rest);
}

function copyOf(document: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
}

function messagesCopyOf(value: unknown): AgentNS.Message[] {
  const messages = messagesOf(value);
  return messages.length === 0 ? [] : (JSON.parse(JSON.stringify(messages)) as AgentNS.Message[]);
}

function messagesOf(value: unknown): AgentNS.Message[] {
  return Array.isArray(value) ? (value as AgentNS.Message[]) : [];
}

function assertAgentId(raw: unknown, t: Translator): string {
  const id = textOf(raw);
  if (id !== undefined && isAgentId(id)) return id;
  throw new HostError(
    "agent-id-invalid",
    t(
      '"{id}" cannot be used as an agent definition id: the id is also the file name (agents/<id>.json), so it may contain only letters, digits, dots, underscores and hyphens, and it must not start with a dot, an underscore or a hyphen',
      { id: String(raw ?? "") },
    ),
    { entity: "agent", agent_id: raw },
  );
}

function agentMissing(id: string, t: Translator): HostError {
  return new HostError(
    "agent-missing",
    t('The data root has no agent definition with id "{id}": agents/{id}.json does not exist', {
      id,
    }),
    { entity: "agent", agent_id: id },
  );
}

function agentNotInCatalog(id: string, t: Translator): HostError {
  return new HostError(
    "agent-not-in-catalog",
    t(
      '"{id}" is not an agent definition built into this version: there is no factory definition to restore',
      { id },
    ),
    { entity: "agent", agent_id: id },
  );
}

function agentIdImmutable(id: string, next: unknown, t: Translator): HostError {
  return new HostError(
    "agent-id-immutable",
    t(
      'The id of agent definition "{id}" cannot be changed: the defaults, session rows and the permission lists of other definitions all refer to it by id, so renaming it would change those references too',
      { id },
    ),
    { entity: "agent", agent_id: id, nextId: next },
  );
}
