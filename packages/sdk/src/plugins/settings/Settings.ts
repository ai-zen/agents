import { resolve } from "node:path";

import type { App } from "../../app/App.js";
import { asArray, asRecord, textOf } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import type { RecordUndo } from "../../app/scope.js";
import { HostError } from "../../app/errors.js";
import { listImageModels, listModels } from "../models/catalog.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { projectSettingsFile, settingsFileAt } from "./file.js";
import { Layer } from "./layer.js";
import {
  SettingsReads,
  type SettingEntry,
  type SettingLayer,
  type SettingRowWithLayer,
  type SettingsRefs,
  type SettingsWhere,
  type SettingsFile,
} from "./types.js";
import { accepts, requirementOf, shown } from "./validate.js";

export {
  settingRowSchema,
  SettingsReads,
  VIEW_MODES,
  type SettingChoices,
  type SettingEntry,
  type SettingLayer,
  type SettingRowWithLayer,
  type SettingsFile,
  type SettingsRefs,
  type SettingsWhere,
  type SettingType,
  type ViewMode,
} from "./types.js";

interface SettingWrite {
  readonly key: string;
  readonly value: unknown;

  readonly layer?: "user" | "workspace";

  readonly workspace_id?: string;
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

  async rowsOf(workspace_id?: string): Promise<SettingRowWithLayer[]> {
    const view = workspace_id === undefined ? this : await this.forWorkspace(workspace_id);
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
            "Writing a project-level setting needs `workspace_id`: without it there is no way to tell which `settings.json` to change",
          ),
          { entity: "setting", settingKey: key, field: "workspace_id" },
        );
      }
      const scope = await this.forWorkspace(workspace_id);
      await this.writeInto(scope, key, value);
      return [...scope.rows()];
    }

    const view = workspace_id === undefined ? this : await this.forWorkspace(workspace_id);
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
        t('The data root has no agent definition "{id}" (agents/{id}.json)', { id: value }),
        { entity: "agent", agent_id: value },
      );
    }

    if (key === "default_image_model") {
      if (hasId(listImageModels(refs), value)) return;
      throw new HostError(
        "default-image-model-missing",
        t('The configuration has no image model with id "{id}"', { id: value }),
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
        t('The configuration has no model with id "{id}"', { id: value }),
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
        this.translatorAt({})(
          'Cannot read the settings of workspace "{workspace_id}": the store holds no such record',
          {
            workspace_id,
          },
        ),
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
      t('Setting "{key}" does not accept the value {value}: the field{requirement}', {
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
      at,
    );
    this.projects.set(at, layer);
    return layer;
  }

  private whereOf(project: Layer | undefined): SettingsWhere {
    return project?.cwd === undefined ? {} : { cwd: project.cwd };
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

function hasId(value: unknown, id: string): boolean {
  return asArray(value).some((row) => textOf(asRecord(row).id) === id);
}
