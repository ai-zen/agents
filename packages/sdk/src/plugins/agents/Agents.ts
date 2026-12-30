import { readdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";

import { AgentNS, REASONING_LEVELS } from "@ai-zen/agents-core";
import type { ReasoningLevel } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import { translatedLog, type Translator } from "../../app/translator/index.js";
import { writeJsonFile } from "../../app/bootstrap.js";
import { asRecord, describe, reportUnknownKeys, textOf } from "../../app/document.js";
import { ownGenerationProblem, stamped } from "../../app/generation.js";
import type { RowCells } from "../../app/Rows.js";
import { migrateAgentDocument } from "../../app/legacy.js";
import { DENY_ALL, dimensionSchema, type Permissions, permissionsIn } from "./Permissions.js";
import { HostError } from "../../app/errors.js";
import { listModels } from "../models/catalog.js";
import { reloadDefinition } from "./reload.js";
import {
  type AgentDefinition,
  type AgentDefinitionRow,
  type AgentModelParams,
  agentDefinitionWireRowOf,
  definitionExtOf,
} from "./records.js";

export type { AgentDefinition } from "./records.js";

export type AgentsDeps = Pick<
  App,
  | "paths"
  | "log"
  | "rows"
  | "seed"
  | "models"
  | "store"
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

export function isAgentId(id: string): boolean {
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
    if (!isAgentId(id)) {
      throw new HostError(
        "agent-id-invalid",
        this.app.translator.t(
          "「{id}」不能作为助手定义 id：id 同时用作文件名（agents/<id>.json），只能包含字母、数字、点、下划线和连字符，且不能以点、下划线或连字符开头",
          { id },
        ),
        { entity: "agent", agent_id: id },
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
        "agent-id-mismatch",
        this.app.translator.t(
          "定义中的 id 为「{given}」，但文件名为「{id}」：文件内的 id 必须与文件名一致",
          { given: String(document.id), id },
        ),
        { entity: "agent", agent_id: id },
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
        this.app.translator.t("已存在 id 为「{id}」的助手定义：如需修改，请使用 update", { id }),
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

    if (withoutTimestamps(merged) === withoutTimestamps(current)) return { id, document: current };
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
    const id = textOf(document.id);
    if (id === undefined || !isAgentId(id)) {
      throw new HostError(
        "agent-id-invalid",
        this.app.translator.t(
          "「{id}」不能作为助手定义 id：id 同时用作文件名（agents/<id>.json），只能包含字母、数字、点、下划线和连字符，且不能以点、下划线或连字符开头",
          { id: String(document.id ?? "") },
        ),
        { entity: "agent", agent_id: document.id },
      );
    }

    if (
      !Array.isArray(document.messages) ||
      !document.messages.some((message) => asRecord(message).role === AgentNS.Role.System)
    ) {
      throw new HostError(
        "agent-system-message-missing",
        this.app.translator.t(
          "助手定义「{id}」的模板中至少需要一条 role 为 system 的消息：缺少该消息时，定义没有系统提示词",
          { id },
        ),
        { entity: "agent", agent_id: id },
      );
    }

    if (document.permissions !== undefined && document.permissions !== null) {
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
            this.app.translator.t(
              "助手定义「{id}」的 {dimension} 权限只能填写 { allow: [...] } 或 { deny: [...] } 其中之一：两者不能同时给出，也不能都不给出",
              { id, dimension },
            ),
            { entity: "agent", agent_id: id, dimension },
          );
        }

        const names = allow ?? deny;
        if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
          throw new HostError(
            "agent-permission-names",
            this.app.translator.t(
              "助手定义「{id}」的 {dimension} 权限必须是名称列表（字符串数组）",
              { id, dimension },
            ),
            { entity: "agent", agent_id: id, dimension },
          );
        }
      }
    }

    if (document.model_params !== undefined) {
      if (
        document.model_params === null ||
        typeof document.model_params !== "object" ||
        Array.isArray(document.model_params)
      ) {
        throw new HostError(
          "agent-model-params-invalid",
          this.app.translator.t("助手定义「{id}」的 model_params 必须是对象", { id }),
          { entity: "agent", agent_id: id, field: "model_params" },
        );
      }
      const params = asRecord(document.model_params);
      if (params.reasoning_level !== undefined) {
        const level = params.reasoning_level;
        if (typeof level !== "string" || !isReasoningLevel(level)) {
          throw new HostError(
            "agent-model-params-invalid",
            this.app.translator.t(
              "助手定义「{id}」的 model_params.reasoning_level 必须是 {levels} 之一，实际写入的是 {wrote}",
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
    }

    const model_id = textOf(document.model_id);
    if (
      model_id !== undefined &&
      !listModels(this.app).some((row) => textOf(row.id) === model_id)
    ) {
      throw new HostError(
        "agent-model-missing",
        this.app.translator.t("配置中没有 id 为「{model_id}」的模型", { model_id }),
        {
          entity: "model",
          model_id,
        },
      );
    }

    for (const cells of this.app.rows.claims("agent")) {
      cells.checkFile?.(document, this.app.translator.t);
    }

    return document;
  }
}

interface DefinitionEntry {
  readonly file: string;
  readonly row: Omit<AgentDefinitionRow, "ext">;
  readonly document: Record<string, unknown>;

  folded?: { readonly claims: readonly RowCells[]; readonly definition: AgentDefinition };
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

async function readDir(dir: string, log: Log, t: Translator): Promise<DefinitionEntry[]> {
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

async function readOne(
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
    if (!silent) log.warn(t("无法读取助手定义「{file}」：{why}", { file, why: describe(cause) }));
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    log.warn(t("无法读取助手定义「{file}」：该文件的内容不是 JSON 对象", { file }));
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
      log.warn(t("无法写回迁移后的助手定义「{file}」：{why}", { file, why: describe(cause) }));
    }
  }
  const name = basename(file, ".json");
  const self = textOf(document.id);
  if (self !== undefined && self !== name) {
    log.warn(
      t(
        "无法读取助手定义「{file}」：该定义自称「{self}」，而定义的 id 就是文件名「{name}」（agents/<id>.json）",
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

function withoutUpdatedAt(document: Record<string, unknown>): string {
  const { updated_at: _updatedAt, ...rest } = document;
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
  "model_id",
  "model_params",
  "permissions",
  "messages",
  "custom",
  "created_at",
  "updated_at",
  "version",
] as const;

function reportUnknownFields(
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
      (key) => log.warn(t("无法读取助手定义「{file}」的 {key}：是未知字段，已忽略", { file, key })),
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
        "无法使用助手定义「{file}」的「model_params」：写入的不是对象，因此该定义下的会话不设默认思考档位",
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
        "无法读取助手定义「{file}」的 model_params.reasoning_level：实际写入的是 {wrote}，不是内核支持的思考档位（{levels}），因此该字段不生效",
        { file, wrote: wroteOf(level), levels: REASONING_LEVELS.join("、") },
      ),
    );
    return { reasoning_level: null };
  }
  return { reasoning_level: level };
}

function isReasoningLevel(level: string): level is ReasoningLevel {
  return REASONING_LEVELS.some((known) => known === level);
}

function wroteOf(value: unknown): string {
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

function messagesOf(value: unknown): AgentNS.Message[] {
  return Array.isArray(value) ? (value as AgentNS.Message[]) : [];
}

function withoutTimestamps(document: Record<string, unknown>): string {
  const { created_at: _createdAt, updated_at: _updatedAt, ...rest } = document;
  return JSON.stringify(rest);
}

function agentMissing(id: string, t: Translator): HostError {
  return new HostError(
    "agent-missing",
    t("数据根上没有 id 为「{id}」的助手定义：agents/{id}.json 不存在", { id }),
    { entity: "agent", agent_id: id },
  );
}

function agentNotInCatalog(id: string, t: Translator): HostError {
  return new HostError(
    "agent-not-in-catalog",
    t("「{id}」不是当前版本出厂内置的助手定义：没有可恢复的出厂定义", { id }),
    { entity: "agent", agent_id: id },
  );
}

function agentIdImmutable(id: string, next: unknown, t: Translator): HostError {
  return new HostError(
    "agent-id-immutable",
    t(
      "助手定义「{id}」的 id 不能修改：默认项、会话行和其他定义中的权限名单都按 id 引用它，改名会同时改变这些引用",
      { id },
    ),
    { entity: "agent", agent_id: id, nextId: next },
  );
}
