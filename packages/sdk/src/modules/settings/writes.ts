import type { App } from "../../app/App.js";
import { asArray, asRecord, textOf } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import { listImageModels, listModels } from "../models/catalog.js";
import type { SettingRowWithLayer, Settings, SettingsScope } from "./Settings.js";

export type SettingsWriteDeps = Pick<App, "settings" | "definitions" | "store" | "seed">;

export interface SettingWrite {
  readonly key: string;
  readonly value: unknown;

  readonly layer?: "user" | "workspace";

  readonly workspaceId?: string;
}

export async function settingsViewOf(
  app: SettingsWriteDeps,
  workspaceId?: string,
): Promise<Settings | SettingsScope> {
  return workspaceId === undefined ? app.settings : await app.settings.forWorkspace(workspaceId);
}

export async function settingsRowsOf(
  app: SettingsWriteDeps,
  workspaceId?: string,
): Promise<SettingRowWithLayer[]> {
  const view = await settingsViewOf(app, workspaceId);
  return [...view.rows()];
}

export async function writeSetting(
  app: SettingsWriteDeps,
  input: SettingWrite,
): Promise<SettingRowWithLayer[]> {
  const { key, value, layer, workspaceId } = input;
  if (layer === "workspace") {
    if (workspaceId === undefined) {
      throw new HostError(
        "invalid-params",
        "input-invalid",
        "写入项目层级的设置需要提供 `workspaceId`：缺少该参数无法确定要修改哪一个 `settings.json`",
        { entity: "setting", settingKey: key, field: "workspaceId" },
      );
    }
    const scope = await app.settings.forWorkspace(workspaceId);
    await writeInto(app, scope, key, value);
    return [...scope.rows()];
  }

  const view = await settingsViewOf(app, workspaceId);
  await writeInto(app, app.settings, key, value);
  return [...view.rows()];
}

async function writeInto(
  app: SettingsWriteDeps,
  target: Settings | SettingsScope,
  key: string,
  value: unknown,
): Promise<void> {
  if (value === null) {
    await target.reset(key);
    return;
  }
  assertReference(app, key, value);
  await target.write(key, value);
}

function assertReference(app: SettingsWriteDeps, key: string, value: unknown): void {
  if (typeof value !== "string") return;

  if (key === "defaultAgent") {
    if (app.definitions.list().some((definition) => definition.id === value)) return;
    throw new HostError(
      "invalid-params",
      "default-agent-missing",
      `数据根上没有助手定义「${value}」（agents/${value}.json）`,
      { entity: "agentDefinition", agentDefinitionId: value },
    );
  }

  if (key === "defaultImageModel") {
    if (hasId(listImageModels(app), value)) return;
    throw new HostError(
      "invalid-params",
      "default-image-model-missing",
      `配置中没有 id 为「${value}」的图片模型`,
      { entity: "imageModel", imageModelId: value },
    );
  }

  if (key === "defaultModel" || key === "defaultMigrationModel" || key === "namingModel") {
    if (hasId(listModels(app), value)) return;
    throw new HostError(
      "invalid-params",
      "default-model-missing",
      `配置中没有 id 为「${value}」的模型`,
      { entity: "model", modelId: value },
    );
  }
}

function hasId(value: unknown, id: string): boolean {
  return asArray(value).some((row) => textOf(asRecord(row).id) === id);
}
