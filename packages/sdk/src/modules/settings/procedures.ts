import { z } from "zod";

import type { App } from "../../app/App.js";
import { asArray, asRecord, textOf } from "../../app/document.js";
import { HostError } from "../../link/hostError.js";
import { listImageModels, listModels } from "../models/catalog.js";
import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { Settings, SettingsScope } from "./Settings.js";

const settingRowSchema = z.object({
  key: z.string(),
  type: z.enum(["boolean", "number", "string"]),
  values: z.array(z.string()).optional(),
  range: z.object({ min: z.number().optional(), max: z.number().optional() }).optional(),
  choices: z.enum(["agents", "models", "imageModels"]).optional(),
  default: z.unknown(),
  label: z.string(),
  value: z.unknown(),
  layer: z.enum(["workspace", "user", "default"]),
});

const settingsResult = z.object({ settings: z.array(settingRowSchema) });

export const settingsProcedures = {

  "settings.get": procedure({
    kind: "query",
    input: z.object({ workspaceId: z.string().optional() }).optional(),
    output: settingsResult,
  }),

  "settings.set": procedure({
    kind: "mutation",
    input: z.object({
      key: z.string(),
      value: z.unknown().refine((one) => one !== undefined, "value is required"),
      layer: z.enum(["user", "workspace"]).optional(),
      workspaceId: z.string().optional(),
    }),
    output: settingsResult,
  }),
} as const;

export function settingsHandlers(app: App): HandlersOf<typeof settingsProcedures> {
  return {
    "settings.get": async (input) => {
      const view = await viewOf(app, input?.workspaceId);
      return { settings: [...view.rows()] };
    },

    "settings.set": async ({ key, value, layer, workspaceId }) => {
      if (layer === "workspace") {
        if (workspaceId === undefined) {
          throw new HostError(
            "invalid-params",
            "input-invalid",
            "写项目那一层的设置要给 `workspaceId`：不知道是哪个项目，就不知道改哪一份 `settings.json`",
            { entity: "setting", settingKey: key, field: "workspaceId" },
          );
        }
        const scope = await app.settings.forWorkspace(workspaceId);
        await writeInto(app, scope, key, value);
        return { settings: [...scope.rows()] };
      }

      const view = await viewOf(app, workspaceId);
      await writeInto(app, app.settings, key, value);
      return { settings: [...view.rows()] };
    },
  };
}

async function viewOf(app: App, workspaceId: string | undefined): Promise<Settings | SettingsScope> {
  return workspaceId === undefined ? app.settings : await app.settings.forWorkspace(workspaceId);
}

async function writeInto(
  app: App,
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

function assertReference(app: App, key: string, value: unknown): void {
  if (typeof value !== "string") return;

  if (key === "defaultAgent") {
    if (app.definitions.list().some((definition) => definition.id === value)) return;
    throw new HostError(
      "invalid-params",
      "default-agent-missing",
      `这份数据根上没有助手定义「${value}」（agents/${value}.json）`,
      { entity: "agentDefinition", agentDefinitionId: value },
    );
  }

  if (key === "defaultImageModel") {
    if (hasId(listImageModels(app), value)) return;
    throw new HostError(
      "invalid-params",
      "default-image-model-missing",
      `配置里没有 id 为「${value}」的图片模型`,
      { entity: "imageModel", imageModelId: value },
    );
  }

  if (key === "defaultModel" || key === "defaultMigrationModel" || key === "namingModel") {
    if (hasId(listModels(app), value)) return;
    throw new HostError(
      "invalid-params",
      "default-model-missing",
      `配置里没有 id 为「${value}」的模型`,
      { entity: "model", modelId: value },
    );
  }
}

function hasId(value: unknown, id: string): boolean {
  return asArray(value).some((row) => textOf(asRecord(row).id) === id);
}
