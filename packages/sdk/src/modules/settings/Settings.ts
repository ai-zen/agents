import { resolve } from "node:path";

import { DEFAULT_ABORTED_TOOL_ROUND_REASON } from "@ai-zen/agents-core";
import type { AbortedMessageStrategy, AbortedToolRoundStrategy } from "@ai-zen/agents-core";

import { describe, reportUnknownKeys } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import type { RecordUndo } from "../../app/scope.js";
import { HostError } from "../../app/errors.js";
import { projectSettingsFile, settingsFileAt } from "./file.js";
import {
  memberOf,
  parseJsonc,
  withMemberAdded,
  withMemberRemoved,
  withValueIn,
  type JsoncNode,
} from "./jsonc.js";

export interface SettingsFile {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

export type SettingType = "boolean" | "number" | "string";

export type SettingChoices = "agents" | "models" | "imageModels";

export interface SettingEntry<T = unknown> {
  readonly key: string;
  readonly type: SettingType;

  readonly values?: readonly string[];

  readonly range?: { readonly min?: number; readonly max?: number };

  readonly choices?: SettingChoices;
  readonly default: T;

  readonly label: string;
}

export type SettingLayer = "workspace" | "user" | "default";

export interface SettingRow {
  readonly key: string;
  readonly type: SettingType;
  readonly values?: string[];
  readonly range?: { readonly min?: number; readonly max?: number };
  readonly choices?: SettingChoices;
  readonly default: unknown;
  readonly label: string;
  readonly value: unknown;
}

export interface SettingRowWithLayer extends SettingRow {
  readonly layer: SettingLayer;
}

export interface InterruptStrategies {
  readonly message: AbortedMessageStrategy;

  readonly toolRound: AbortedToolRoundStrategy;

  readonly toolRoundReason: string;
}

export interface SettingsView {
  read<T>(key: string): T;
  readonly language: string;
  readonly autoTitle: boolean;
  readonly maxToolOutput: number;
  readonly defaultAgent: string | null;
  readonly defaultModel: string | null;
  readonly defaultImageModel: string | null;
  readonly namingModel: string | null;
  interruptStrategies(): InterruptStrategies;
}

abstract class SettingsReads implements SettingsView {
  abstract read<T>(key: string): T;

  get language(): string {
    return this.read<string>("language");
  }

  get autoTitle(): boolean {
    return this.read<boolean>("autoTitle");
  }

  get maxToolOutput(): number {
    return this.read<number>("maxToolOutput");
  }

  get defaultAgent(): string | null {
    return idOf(this.read<string | null>("defaultAgent"));
  }

  get defaultModel(): string | null {
    return idOf(this.read<string | null>("defaultModel"));
  }

  get defaultImageModel(): string | null {
    return idOf(this.read<string | null>("defaultImageModel"));
  }

  get namingModel(): string | null {
    return idOf(this.read<string | null>("namingModel"));
  }

  interruptStrategies(): InterruptStrategies {
    return {
      message: this.read<AbortedMessageStrategy>("abortedMessageStrategy"),
      toolRound: this.read<AbortedToolRoundStrategy>("abortedToolRoundStrategy"),
      toolRoundReason: DEFAULT_ABORTED_TOOL_ROUND_REASON,
    };
  }
}

class Layer {
  readonly overrides = new Map<string, unknown>();

  private text = "";

  private tree: JsoncNode | undefined;

  private trouble: string | undefined;

  private unknownWarned: ReadonlySet<string> = new Set();

  private badWarned: ReadonlyMap<string, string> = new Map();

  private troubleSaid = "";

  constructor(
    private readonly file: SettingsFile,
    readonly at: string,
    private readonly entries: ReadonlyMap<string, SettingEntry>,
    private readonly log: Log,
  ) {}

  get broken(): string | undefined {
    return this.trouble;
  }

  async load(): Promise<void> {
    let text: string;
    try {
      text = await this.file.read();
    } catch (cause) {
      this.markBroken(`Cannot read "${this.at}": ${describe(cause)}`);
      return;
    }
    this.text = text;

    if (text.trim() === "") {
      this.tree = undefined;
      this.trouble = undefined;
      this.troubleSaid = "";
      this.overrides.clear();
      return;
    }

    const parsed = parseJsonc(text);
    if (!parsed.ok) {
      const { message, line, column } = parsed.error;
      this.markBroken(`Cannot read "${this.at}": ${message} (line ${line}, column ${column})`);
      return;
    }
    if (parsed.root.kind !== "object") {
      this.markBroken(
        `Cannot read "${this.at}": the document is a ${parsed.root.kind}, not a JSON object`,
      );
      return;
    }

    this.tree = parsed.root;
    this.trouble = undefined;
    this.troubleSaid = "";
    this.apply(parsed.root);
  }

  async store(key: string, value: unknown): Promise<void> {
    if (this.trouble !== undefined) {
      throw new HostError(
        "invalid-params",
        "config-unreadable",
        `这次写入一个字都没写：${this.trouble}`,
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

  private markBroken(why: string): void {
    this.tree = undefined;
    this.trouble = why;
    this.overrides.clear();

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

    this.reportUnknown(unknown);
  }

  private reportBad(entry: SettingEntry, value: JsoncNode): void {
    const raw = this.text.slice(value.start, value.end);
    if (this.badWarned.get(entry.key) === raw) return;
    this.badWarned = new Map(this.badWarned).set(entry.key, raw);
    this.log.warn(
      `Cannot use ${entry.key} of "${this.at}": this setting${requirementInLog(entry)}, so its default is in force (wrote ${raw})`,
    );
  }

  private reportUnknown(keys: readonly string[]): void {
    this.unknownWarned = reportUnknownKeys(
      keys,
      this.unknownWarned,
      (key) => key,
      (key) => this.log.warn(`Cannot read ${key} of "${this.at}": unknown field, ignored`),
    );
  }
}

export interface SettingsWhere {
  readonly workspaceId?: string;
  readonly cwd?: string;
}

export class Settings extends SettingsReads {
  private readonly entries = new Map<string, SettingEntry>();

  private readonly user: Layer;

  private readonly projects = new Map<string, Layer>();

  constructor(
    file: SettingsFile,
    at: string,
    private readonly log: Log,
    private readonly record?: RecordUndo,
    private readonly cwdOf: (workspaceId: string) => string | undefined = () => undefined,
  ) {
    super();
    this.user = new Layer(file, at, this.entries, log);
  }

  register(entry: SettingEntry): void {
    if (this.entries.has(entry.key)) {
      throw new Error(`设置格「${entry.key}」被两处登记：一格只有一个主人`);
    }
    this.entries.set(entry.key, entry);

    this.record?.(() => {
      this.entries.delete(entry.key);
    });
  }

  read<T>(key: string): T {
    return this.valueOf(key, undefined) as T;
  }

  rows(): readonly SettingRowWithLayer[] {
    return this.rowsOf(undefined);
  }

  async load(): Promise<void> {
    await this.user.load();
  }

  async write(key: string, value: unknown): Promise<void> {
    this.check(key, value);
    await this.user.store(key, value);
  }

  async reset(key: string): Promise<void> {
    this.check(key, undefined);
    await this.user.store(key, undefined);
  }

  async forWorkspace(workspaceId: string): Promise<SettingsScope> {
    const cwd = this.cwdOf(workspaceId);
    if (cwd === undefined) {
      throw new HostError(
        "not-found",
        "workspace-missing",
        `读不出项目「${workspaceId}」的设置：库上没有这一行`,
        { entity: "workspace", workspaceId },
      );
    }
    return await this.forCwd(cwd);
  }

  async forCwd(cwd: string): Promise<SettingsScope> {
    const layer = this.layerAt(cwd);
    await layer.load();
    return new SettingsScope(this, layer);
  }

  scoped(where: SettingsWhere): SettingsView {
    const cwd =
      where.cwd ?? (where.workspaceId === undefined ? undefined : this.cwdOf(where.workspaceId));
    const layer = cwd === undefined ? undefined : this.projects.get(resolve(cwd));
    return layer === undefined ? this : new SettingsScope(this, layer);
  }

  forgetProject(cwd: string): void {
    this.projects.delete(resolve(cwd));
  }

  valueOf(key: string, project: Layer | undefined): unknown {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      throw new Error(`设置格「${key}」没有主人：没有人登记的格读不到`);
    }
    const fromProject = project?.overrides.get(key);
    if (fromProject !== undefined) return fromProject;
    const fromUser = this.user.overrides.get(key);
    if (fromUser !== undefined) return fromUser;
    return entry.default;
  }

  rowsOf(project: Layer | undefined): readonly SettingRowWithLayer[] {
    return [...this.entries.values()].map((entry) => ({
      key: entry.key,
      type: entry.type,
      ...(entry.values === undefined ? {} : { values: [...entry.values] }),
      ...(entry.range === undefined ? {} : { range: entry.range }),
      ...(entry.choices === undefined ? {} : { choices: entry.choices }),
      default: entry.default,
      label: entry.label,
      value: this.valueOf(entry.key, project),
      layer: this.layerOf(entry.key, project),
    }));
  }

  check(key: string, value: unknown): void {
    const entry = this.entryOf(key);
    if (value === undefined) return;
    if (accepts(entry, value)) return;
    throw new HostError(
      "invalid-params",
      "input-invalid",
      `设置「${key}」收不下 ${shown(value)}：该字段${requirementOf(entry)}`,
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
    const layer = new Layer(settingsFileAt(path), path, this.entries, this.log);
    this.projects.set(at, layer);
    return layer;
  }

  private entryOf(key: string): SettingEntry {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      throw new Error(`设置格「${key}」没有主人：要写的那个字段要么有人登记，要么它不存在`);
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

  get at(): string {
    return this.layer.at;
  }

  get broken(): string | undefined {
    return this.layer.broken;
  }

  read<T>(key: string): T {
    return this.settings.valueOf(key, this.layer) as T;
  }

  rows(): readonly SettingRowWithLayer[] {
    return this.settings.rowsOf(this.layer);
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

function requirementOf(entry: SettingEntry): string {
  if (entry.type === "boolean") return "只能收 true 或 false";
  if (entry.type === "number") return `得是一个数${rangeOf(entry)}`;
  if (entry.values !== undefined) return `只能收 ${entry.values.join("、")} 之一`;
  return "得是一句话（字符串）";
}

function requirementInLog(entry: SettingEntry): string {
  if (entry.type === "boolean") return " must be true or false";
  if (entry.type === "number") return ` must be a number${rangeInLog(entry)}`;
  if (entry.values !== undefined) return ` must be one of ${entry.values.join(", ")}`;
  return " must be a string";
}

function rangeOf(entry: SettingEntry): string {
  const { min, max } = entry.range ?? {};
  if (min !== undefined && max !== undefined) return `，在 ${min} 与 ${max} 之间`;
  if (min !== undefined) return `，不小于 ${min}`;
  if (max !== undefined) return `，不大于 ${max}`;
  return "";
}

function rangeInLog(entry: SettingEntry): string {
  const { min, max } = entry.range ?? {};
  if (min !== undefined && max !== undefined) return ` between ${min} and ${max}`;
  if (min !== undefined) return ` of at least ${min}`;
  if (max !== undefined) return ` of at most ${max}`;
  return "";
}

function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

function idOf(value: string | null): string | null {
  return value === null || value === "" ? null : value;
}
