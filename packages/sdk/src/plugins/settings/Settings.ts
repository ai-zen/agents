import { resolve } from "node:path";

import type { AbortedStrategy } from "@ai-zen/agents-core";
import { z } from "zod";

import type { App } from "../../app/App.js";
import { asArray, asRecord, describe, reportUnknownKeys, textOf } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import type { RecordUndo } from "../../app/scope.js";
import { HostError } from "../../app/errors.js";
import { listImageModels, listModels } from "../models/catalog.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { projectSettingsFile, settingsFileAt } from "./file.js";
import {
  memberOf,
  parseJsonc,
  withMemberAdded,
  withMemberKeyRenamed,
  withMemberRemoved,
  withValueIn,
  type JsoncNode,
} from "./jsonc.js";
import { SETTINGS_LEGACY_KEYS } from "../../app/legacy.js";

export interface SettingsFile {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

export type SettingType = "boolean" | "number" | "string";

export type SettingChoices = "agents" | "models" | "image_models";

export interface SettingEntry<T = unknown> {
  readonly key: string;
  readonly title?: string;
  readonly type: SettingType;

  readonly values?: readonly string[];

  readonly range?: { readonly min?: number; readonly max?: number };

  readonly choices?: SettingChoices;
  readonly default: T;

  readonly label: string;
}

export type SettingLayer = "workspace" | "user" | "default";

export const VIEW_MODES = ["detailed", "brief"] as const;

export type ViewMode = (typeof VIEW_MODES)[number];

export const settingRowSchema = z.object({
  key: z.string(),
  type: z.enum(["boolean", "number", "string"]),
  values: z.array(z.string()).optional(),
  range: z.object({ min: z.number().optional(), max: z.number().optional() }).optional(),
  choices: z.enum(["agents", "models", "image_models"]).optional(),
  default: z.unknown(),
  title: z.string().optional(),
  label: z.string(),
  value: z.unknown(),
  layer: z.enum(["workspace", "user", "default"]),
});

export type SettingRowWithLayer = z.infer<typeof settingRowSchema>;

export abstract class SettingsReads {
  abstract read<T>(key: string): T;

  get language(): string {
    return this.read<string>("language");
  }

  get auto_title(): boolean {
    return this.read<boolean>("auto_title");
  }

  get max_tool_output(): number {
    return this.read<number>("max_tool_output");
  }

  get default_agent(): string | null {
    return idOf(this.read<string | null>("default_agent"));
  }

  get default_model(): string | null {
    return idOf(this.read<string | null>("default_model"));
  }

  get default_migration_model(): string | null {
    return idOf(this.read<string | null>("default_migration_model"));
  }

  get default_image_model(): string | null {
    return idOf(this.read<string | null>("default_image_model"));
  }

  get naming_model(): string | null {
    return idOf(this.read<string | null>("naming_model"));
  }

  get aborted_strategy(): AbortedStrategy {
    return this.read<AbortedStrategy>("aborted_strategy");
  }

  get view_mode(): ViewMode {
    return this.read<ViewMode>("view_mode");
  }

  get bell_on_idle(): boolean {
    return this.read<boolean>("bell_on_idle");
  }

  get child_reclaim_minutes(): number {
    return this.read<number>("child_reclaim_minutes");
  }

  get attend_silences_reply(): boolean {
    return this.read<boolean>("attend_silences_reply");
  }
}

class Layer {
  readonly overrides = new Map<string, unknown>();

  private text = "";

  private tree: JsoncNode | undefined;

  private trouble: string | undefined;

  private unknownWarned: ReadonlySet<string> = new Set();

  private unknown: readonly string[] = [];

  private badWarned: ReadonlyMap<string, string> = new Map();

  private troubleSaid = "";

  constructor(
    private readonly file: SettingsFile,
    readonly where: string,
    private readonly entries: ReadonlyMap<string, SettingEntry>,
    private readonly log: Log,
    private readonly t: Translator = passThrough,
  ) {}

  get broken(): string | undefined {
    return this.trouble;
  }

  async load(): Promise<void> {
    let text: string;
    try {
      text = await this.file.read();
    } catch (cause) {
      this.markBroken(
        this.t("无法读取「{file}」：{why}", { file: this.where, why: describe(cause) }),
      );
      return;
    }
    this.text = text;

    if (text.trim() === "") {
      this.tree = undefined;
      this.trouble = undefined;
      this.troubleSaid = "";
      this.overrides.clear();
      this.unknown = [];
      return;
    }

    const parsed = parseJsonc(text);
    if (!parsed.ok) {
      const { source, params, line, column } = parsed.error;
      this.markBroken(
        this.t("无法读取「{file}」：{why}（第 {line} 行、第 {column} 列）", {
          file: this.where,
          why: this.t(source, params),
          line,
          column,
        }),
      );
      return;
    }
    if (parsed.root.kind !== "object") {
      this.markBroken(
        this.t("无法读取「{file}」：该文档是 {kind}，不是 JSON 对象", {
          file: this.where,
          kind: parsed.root.kind,
        }),
      );
      return;
    }

    const tree = await this.migrateLegacyKeys(parsed.root);
    this.tree = tree;
    this.trouble = undefined;
    this.troubleSaid = "";
    this.apply(tree);
  }

  private async migrateLegacyKeys(root: JsoncNode): Promise<JsoncNode> {
    let text = this.text;
    let tree = root;
    let changed = false;

    for (const [legacy, current] of Object.entries(SETTINGS_LEGACY_KEYS)) {
      const oldMember = memberOf(tree, legacy);
      if (oldMember === undefined) continue;
      const next = memberOf(tree, current);
      text =
        next === undefined
          ? withMemberKeyRenamed(text, oldMember, current)
          : withMemberRemoved(text, oldMember);
      changed = true;
      const reparsed = parseJsonc(text);
      if (!reparsed.ok) return root;
      tree = reparsed.root;
    }

    if (!changed) return root;
    this.text = text;
    try {
      await this.file.write(text);
    } catch (cause) {
      this.log.warn(
        this.t("无法写回迁移后的设置文件「{file}」：{why}", {
          file: this.where,
          why: describe(cause),
        }),
      );
    }
    return tree;
  }

  async store(key: string, value: unknown): Promise<void> {
    if (this.trouble !== undefined) {
      throw new HostError(
        "config-unreadable",
        this.t("未写入任何内容：{why}", { why: this.trouble }),
      );
    }

    const member = this.tree === undefined ? undefined : memberOf(this.tree, key);
    let next: string;
    if (value === undefined) {
      if (member === undefined) return;
      next = withMemberRemoved(this.text, member);
    } else if (member !== undefined) {
      next = withValueIn(this.text, member, value);
    } else if (this.tree === undefined) {
      next = `{\n  ${JSON.stringify(key)}: ${JSON.stringify(value)}\n}\n`;
    } else {
      next = withMemberAdded(this.text, this.tree, key, value);
    }

    if (next === this.text) return;
    await this.file.write(next);
    await this.load();
  }

  reapply(): void {
    if (this.tree !== undefined) this.apply(this.tree);
  }

  reportUnknowns(): void {
    this.unknownWarned = reportUnknownKeys(
      this.unknown,
      this.unknownWarned,
      (key) => key,
      (key) =>
        this.log.warn(
          this.t("无法读取「{file}」的 {key}：是未知字段，已忽略", { file: this.where, key }),
        ),
    );
  }

  private markBroken(why: string): void {
    this.tree = undefined;
    this.trouble = why;
    this.overrides.clear();
    this.unknown = [];

    if (this.troubleSaid !== why) {
      this.troubleSaid = why;
      this.log.error(why);
    }
  }

  private apply(root: JsoncNode): void {
    this.overrides.clear();
    const unknown: string[] = [];

    for (const member of root.members) {
      const entry = this.entries.get(member.key);
      if (entry === undefined) {
        unknown.push(member.key);
        continue;
      }
      const value = member.value.value;
      if (accepts(entry, value)) {
        this.overrides.set(member.key, value);
        continue;
      }
      this.reportBad(entry, member.value);
    }

    this.unknown = unknown;
  }

  private reportBad(entry: SettingEntry, value: JsoncNode): void {
    const raw = this.text.slice(value.start, value.end);
    if (this.badWarned.get(entry.key) === raw) return;
    this.badWarned = new Map(this.badWarned).set(entry.key, raw);
    this.log.warn(
      this.t(
        "无法使用「{file}」中的 {key}：该设置项{requirement}，改为使用其默认值（写入的是 {raw}）",
        {
          file: this.where,
          key: entry.key,
          requirement: requirementOf(entry, this.t),
          raw,
        },
      ),
    );
  }
}

interface SettingWrite {
  readonly key: string;
  readonly value: unknown;

  readonly layer?: "user" | "workspace";

  readonly workspace_id?: string;
}

export type SettingsRefs = Pick<App, "agents" | "models">;

export interface SettingsWhere {
  readonly workspace_id?: string;
  readonly cwd?: string;
}

export class Settings extends SettingsReads {
  private readonly entries = new Map<string, SettingEntry>();

  private readonly user: Layer;

  private readonly projects = new Map<string, Layer>();

  private readonly workspaceCwds = new Map<string, string>();

  constructor(
    file: SettingsFile,
    where: string,
    private readonly log: Log,
    private readonly record?: RecordUndo,
    private readonly cwdOf: (workspace_id: string) => Promise<string | undefined> = async () =>
      undefined,
    private readonly refs?: SettingsRefs,
    private readonly translatorAt: (where: SettingsWhere) => Translator = () => passThrough,
  ) {
    super();
    this.user = new Layer(file, where, this.entries, log, this.translatorAt({}));
  }

  register(entry: SettingEntry): void {
    if (this.entries.has(entry.key)) {
      throw new Error(
        `setting "${entry.key}" is registered twice: a setting can be claimed by one module only`,
      );
    }
    this.entries.set(entry.key, entry);
    this.user.reapply();
    for (const layer of this.projects.values()) layer.reapply();

    this.record?.(() => {
      this.entries.delete(entry.key);
    });
  }

  read<T>(key: string): T {
    return this.valueOf(key, undefined) as T;
  }

  rows(): readonly SettingRowWithLayer[] {
    return this.rowsIn(undefined);
  }

  async load(): Promise<void> {
    await this.user.load();
  }

  async viewOf(workspace_id?: string): Promise<Settings | SettingsScope> {
    return workspace_id === undefined ? this : await this.forWorkspace(workspace_id);
  }

  async rowsOf(workspace_id?: string): Promise<SettingRowWithLayer[]> {
    const view = await this.viewOf(workspace_id);
    return [...view.rows()];
  }

  async write(key: string, value: unknown): Promise<void>;
  async write(input: SettingWrite): Promise<SettingRowWithLayer[]>;
  async write(
    keyOrInput: string | SettingWrite,
    value?: unknown,
  ): Promise<void | SettingRowWithLayer[]> {
    if (typeof keyOrInput === "string") {
      this.check(keyOrInput, value);
      await this.user.store(keyOrInput, value);
      return;
    }
    return await this.writeSetting(keyOrInput);
  }

  async setOne(input: SettingWrite): Promise<SettingRowWithLayer> {
    const rows = await this.writeSetting(input);
    const row = rows.find((one) => one.key === input.key);
    if (row === undefined) {
      throw new Error(
        `setting "${input.key}" is not registered: only registered settings can be written`,
      );
    }
    return row;
  }

  private async writeSetting(input: SettingWrite): Promise<SettingRowWithLayer[]> {
    const { key, value, layer, workspace_id } = input;
    if (layer === "workspace") {
      if (workspace_id === undefined) {
        throw new HostError(
          "input-invalid",
          this.translatorAt({})(
            "写入项目层级的设置需要提供 `workspace_id`：缺少该参数无法确定要修改哪一个 `settings.json`",
          ),
          { entity: "setting", settingKey: key, field: "workspace_id" },
        );
      }
      const scope = await this.forWorkspace(workspace_id);
      await this.writeInto(scope, key, value);
      return [...scope.rows()];
    }

    const view = await this.viewOf(workspace_id);
    await this.writeInto(this, key, value);
    return [...view.rows()];
  }

  private async writeInto(
    target: Settings | SettingsScope,
    key: string,
    value: unknown,
  ): Promise<void> {
    if (value === null) {
      await target.reset(key);
      return;
    }
    this.assertReference(key, value);
    await target.write(key, value);
  }

  private assertReference(key: string, value: unknown): void {
    if (typeof value !== "string") return;

    const refs = this.refs;
    if (refs === undefined) {
      throw new Error(
        "setting reference checking needs the App's agents/store/seed: this Settings was not assembled by an App",
      );
    }

    const t = this.translatorAt({});

    if (key === "default_agent") {
      if (refs.agents.list().some((definition) => definition.id === value)) return;
      throw new HostError(
        "default-agent-missing",
        t("数据根上没有助手定义「{id}」（agents/{id}.json）", { id: value }),
        { entity: "agent", agent_id: value },
      );
    }

    if (key === "default_image_model") {
      if (hasId(listImageModels(refs), value)) return;
      throw new HostError(
        "default-image-model-missing",
        t("配置中没有 id 为「{id}」的图片模型", { id: value }),
        {
          entity: "imageModel",
          image_model_id: value,
        },
      );
    }

    if (key === "default_model" || key === "default_migration_model" || key === "naming_model") {
      if (hasId(listModels(refs), value)) return;
      throw new HostError(
        "default-model-missing",
        t("配置中没有 id 为「{id}」的模型", { id: value }),
        {
          entity: "model",
          model_id: value,
        },
      );
    }
  }

  async reset(key: string): Promise<void> {
    this.check(key, undefined);
    await this.user.store(key, undefined);
  }

  async forWorkspace(workspace_id: string): Promise<SettingsScope> {
    const cwd = await this.cwdOf(workspace_id);
    if (cwd === undefined) {
      throw new HostError(
        "workspace-missing",
        this.translatorAt({})("无法读取项目「{workspace_id}」的设置：存储中没有该记录", {
          workspace_id,
        }),
        { entity: "workspace", workspace_id },
      );
    }
    this.workspaceCwds.set(workspace_id, cwd);
    return await this.forCwd(cwd);
  }

  async forCwd(cwd: string): Promise<SettingsScope> {
    const layer = this.layerAt(cwd);
    await layer.load();
    return new SettingsScope(this, layer);
  }

  scoped(where: SettingsWhere): SettingsReads {
    const cwd =
      where.cwd ??
      (where.workspace_id === undefined ? undefined : this.workspaceCwds.get(where.workspace_id));
    const layer = cwd === undefined ? undefined : this.projects.get(resolve(cwd));
    return layer === undefined ? this : new SettingsScope(this, layer);
  }

  forgetProject(cwd: string): void {
    this.projects.delete(resolve(cwd));
  }

  valueOf(key: string, project: Layer | undefined): unknown {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      throw new Error(`setting "${key}" is not registered: an unregistered setting cannot be read`);
    }
    const fromProject = project?.overrides.get(key);
    if (fromProject !== undefined) return fromProject;
    const fromUser = this.user.overrides.get(key);
    if (fromUser !== undefined) return fromUser;
    return entry.default;
  }

  rowsIn(project: Layer | undefined): readonly SettingRowWithLayer[] {
    this.user.reportUnknowns();
    project?.reportUnknowns();
    const t = this.translatorAt(this.whereOf(project));
    return [...this.entries.values()].map((entry) => ({
      key: entry.key,
      type: entry.type,
      ...(entry.values === undefined ? {} : { values: [...entry.values] }),
      ...(entry.range === undefined ? {} : { range: entry.range }),
      ...(entry.choices === undefined ? {} : { choices: entry.choices }),
      default: entry.default,
      ...(entry.title === undefined ? {} : { title: t(entry.title) }),
      label: t(entry.label),
      value: this.valueOf(entry.key, project),
      layer: this.layerOf(entry.key, project),
    }));
  }

  check(key: string, value: unknown): void {
    const entry = this.entryOf(key);
    if (value === undefined) return;
    if (accepts(entry, value)) return;
    const t = this.translatorAt({});
    throw new HostError(
      "input-invalid",
      t("设置「{key}」不接受值 {value}：该字段{requirement}", {
        key,
        value: shown(value),
        requirement: requirementOf(entry, t),
      }),
      { entity: "setting", settingKey: key },
    );
  }

  private layerOf(key: string, project: Layer | undefined): SettingLayer {
    if (project?.overrides.has(key) === true) return "workspace";
    if (this.user.overrides.has(key)) return "user";
    return "default";
  }

  private layerAt(cwd: string): Layer {
    const at = resolve(cwd);
    const known = this.projects.get(at);
    if (known !== undefined) return known;
    const path = projectSettingsFile(at);
    const layer = new Layer(
      settingsFileAt(path),
      path,
      this.entries,
      this.log,
      this.translatorAt({ cwd: at }),
    );
    this.projects.set(at, layer);
    return layer;
  }

  private whereOf(project: Layer | undefined): SettingsWhere {
    if (project === undefined) return {};
    for (const [cwd, one] of this.projects) if (one === project) return { cwd };
    return {};
  }

  private entryOf(key: string): SettingEntry {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      throw new Error(
        `setting "${key}" is not registered: only registered settings can be written`,
      );
    }
    return entry;
  }
}

export class SettingsScope extends SettingsReads {
  constructor(
    private readonly settings: Settings,
    private readonly layer: Layer,
  ) {
    super();
  }

  get where(): string {
    return this.layer.where;
  }

  get broken(): string | undefined {
    return this.layer.broken;
  }

  read<T>(key: string): T {
    return this.settings.valueOf(key, this.layer) as T;
  }

  rows(): readonly SettingRowWithLayer[] {
    return this.settings.rowsIn(this.layer);
  }

  async write(key: string, value: unknown): Promise<void> {
    this.settings.check(key, value);
    await this.layer.store(key, value);
  }

  async reset(key: string): Promise<void> {
    this.settings.check(key, undefined);
    await this.layer.store(key, undefined);
  }
}

function accepts(entry: SettingEntry, value: unknown): boolean {
  if (entry.type === "boolean") return typeof value === "boolean";
  if (entry.type === "number") return withinRange(entry, value);
  if (typeof value !== "string") return false;
  return entry.values === undefined || entry.values.includes(value);
}

function withinRange(entry: SettingEntry, value: unknown): boolean {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  const { min, max } = entry.range ?? {};
  if (min !== undefined && value < min) return false;
  if (max !== undefined && value > max) return false;
  return true;
}

function requirementOf(entry: SettingEntry, t: Translator): string {
  if (entry.type === "boolean") return t("只能为 true 或 false");
  if (entry.type === "number") return `${t("必须是一个数字")}${rangeOf(entry, t)}`;
  if (entry.values !== undefined) {
    return t("只能为 {values} 之一", { values: entry.values.join(t("、")) });
  }
  return t("必须是一个字符串");
}

function rangeOf(entry: SettingEntry, t: Translator): string {
  const { min, max } = entry.range ?? {};
  if (min !== undefined && max !== undefined) {
    return t("，取值范围为 {min} 到 {max}", { min, max });
  }
  if (min !== undefined) return t("，不得小于 {min}", { min });
  if (max !== undefined) return t("，不得大于 {max}", { max });
  return "";
}

function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

function idOf(value: string | null): string | null {
  return value === null || value === "" ? null : value;
}

function hasId(value: unknown, id: string): boolean {
  return asArray(value).some((row) => textOf(asRecord(row).id) === id);
}
