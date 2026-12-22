import { REASONING_LEVELS } from "@ai-zen/agents-core";

import { asArray, asRecord, textOf } from "../../app/document.js";
import type { FactoryConfigDocument } from "../../app/seed.js";
import { HostError } from "../../app/errors.js";
import type { Translator } from "../../app/translator/index.js";
import type { ConfigPatch } from "./endpointWrites.js";

function rowsOf(value: unknown): readonly Record<string, unknown>[] {
  return asArray(value).map((row) => asRecord(row));
}

function idOf(row: Record<string, unknown>): string | undefined {
  return textOf(row.id);
}

function endpointIdOf(row: Record<string, unknown>): string | undefined {
  return textOf(row.endpointId);
}

function isCatalogEndpoint(
  factory: FactoryConfigDocument,
  endpointId: string | undefined,
): boolean {
  if (endpointId === undefined) return false;
  return factory.endpoints.some((endpoint) => endpoint.id === endpointId);
}

function hasEndpoint(document: Record<string, unknown>, endpointId: string | undefined): boolean {
  if (endpointId === undefined) return false;
  return rowsOf(document.endpoints).some((row) => idOf(row) === endpointId);
}

export function createModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  model: Record<string, unknown>,
  t: Translator,
): ConfigPatch {
  const id = textOf(model.id);
  if (id === undefined) {
    throw new HostError(
      "model-id-missing",
      t("该模型缺少非空 id：默认项与会话行通过 id 引用模型，请提供一个 id"),
      { entity: "model" },
    );
  }

  const endpointId = endpointIdOf(model);
  assertUserEndpoint(factory, endpointId, t("新增"), t);

  const models = rowsOf(document.models);
  if (models.some((row) => idOf(row) === id)) {
    throw new HostError("model-exists", t("已存在 id 为「{id}」的模型", { id }), {
      entity: "model",
      modelId: id,
    });
  }

  const next: Record<string, unknown> = { ...model, id };
  assertTextModelWritable(document, next, t);
  return { models: [...models, next] };
}

export function updateModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
  t: Translator,
): ConfigPatch {
  const models = rowsOf(document.models);
  const found = models.find((row) => idOf(row) === id);
  if (found === undefined) throw modelNotFound(id, t);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw modelIdImmutable(id, patch.id, t);
    delete patch.id;
  }

  assertUserEndpoint(factory, endpointIdOf(found), t("修改"), t);
  const next = { ...found, ...patch };
  assertUserEndpoint(factory, endpointIdOf(next), t("指向出厂端点"), t);

  assertTextModelWritable(document, next, t);
  return { models: models.map((row) => (idOf(row) === id ? next : row)) };
}

export function removeModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const models = rowsOf(document.models);
  const removed = models.find((row) => idOf(row) === id);
  if (removed === undefined) throw modelNotFound(id, t);
  assertUserEndpoint(factory, endpointIdOf(removed), t("删除"), t);

  const removedEndpointId = endpointIdOf(removed);
  const remaining = models.filter((row) => idOf(row) !== id);

  const replacement = remaining.find((row) => endpointIdOf(row) === removedEndpointId);
  const replacementId = replacement === undefined ? undefined : idOf(replacement);

  const patch: Record<string, unknown> = { models: remaining };
  for (const field of ["defaultModel", "namingModel"] as const) {
    if (textOf(document[field]) === id) patch[field] = replacementId;
  }
  if (textOf(document.defaultMigrationModel) === id) {
    patch.defaultMigrationModel = replacementId ?? factory.defaultMigrationModel;
  }
  return patch;
}

export function resetModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const models = rowsOf(document.models);
  const found = models.find((row) => idOf(row) === id);
  if (found === undefined) throw modelNotFound(id, t);

  const definition = factory.models.find((row) => row.id === id);
  if (definition === undefined) {
    throw new HostError(
      "model-not-in-catalog",
      t("「{id}」不是当前版本出厂内置的模型：没有可恢复的出厂定义", { id }),
      { entity: "model", modelId: id },
    );
  }

  if (endpointIdOf(found) !== definition.endpointId) {
    throw new HostError(
      "model-reset-endpoint-mismatch",
      t(
        "模型「{id}」当前位于端点「{current}」，而出厂定义将其放在端点「{catalog}」：恢复后它会移到由代码提供的端点下",
        { id, current: endpointIdOf(found) ?? "", catalog: String(definition.endpointId) },
      ),
      { entity: "model", modelId: id, endpointId: endpointIdOf(found) },
    );
  }

  const next: Record<string, unknown> = { ...definition };
  assertEndpointExists(document, definition.endpointId, t);
  return { models: models.map((row) => (idOf(row) === id ? next : row)) };
}

export function createImageModel(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
  t: Translator,
): ConfigPatch {
  const id = textOf(model.id);
  if (id === undefined) {
    throw new HostError(
      "image-model-id-missing",
      t("该图片模型缺少非空 id：默认项通过 id 引用图片模型，请提供一个 id"),
      { entity: "imageModel" },
    );
  }

  const imageModels = rowsOf(document.imageModels);
  if (imageModels.some((row) => idOf(row) === id)) {
    throw new HostError("image-model-exists", t("已存在 id 为「{id}」的图片模型", { id }), {
      entity: "imageModel",
      imageModelId: id,
    });
  }

  const created: Record<string, unknown> = { ...model, id, custom: true };
  assertImageEndpoint(document, created, t);
  return { imageModels: [...imageModels, created] };
}

export function updateImageModel(
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
  t: Translator,
): ConfigPatch {
  const imageModels = rowsOf(document.imageModels);
  const found = imageModels.find((row) => idOf(row) === id);
  if (found === undefined) throw imageModelNotFound(id, t);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw imageModelIdImmutable(id, patch.id, t);
    delete patch.id;
  }

  const next: Record<string, unknown> = { ...found, ...patch, custom: true };
  assertImageEndpoint(document, next, t);
  return { imageModels: imageModels.map((row) => (idOf(row) === id ? next : row)) };
}

export function removeImageModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const imageModels = rowsOf(document.imageModels);
  const removed = imageModels.find((row) => idOf(row) === id);
  if (removed === undefined) throw imageModelNotFound(id, t);
  assertNotFactoryManaged(factory, removed, t);

  const removedEndpointId = endpointIdOf(removed);
  const remaining = imageModels.filter((row) => idOf(row) !== id);
  const replacement = remaining.find((row) => endpointIdOf(row) === removedEndpointId);

  const patch: Record<string, unknown> = { imageModels: remaining };
  if (textOf(document.defaultImageModel) === id) {
    patch.defaultImageModel =
      replacement === undefined ? factory.defaultImageModel : idOf(replacement);
  }
  return patch;
}

export function resetImageModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const imageModels = rowsOf(document.imageModels);
  const found = imageModels.find((row) => idOf(row) === id);
  if (found === undefined) throw imageModelNotFound(id, t);

  const definition = factory.imageModels.find((row) => row.id === id);
  if (definition === undefined) {
    throw new HostError(
      "image-model-not-in-catalog",
      t("「{id}」不是当前版本出厂内置的图片模型：没有可恢复的出厂定义", { id }),
      { entity: "imageModel", imageModelId: id },
    );
  }

  const next: Record<string, unknown> = { ...definition, custom: false };
  assertImageEndpoint(document, next, t);
  return { imageModels: imageModels.map((row) => (idOf(row) === id ? next : row)) };
}

function assertUserEndpoint(
  factory: FactoryConfigDocument,
  endpointId: string | undefined,
  action: string,
  t: Translator,
): void {
  if (!isCatalogEndpoint(factory, endpointId)) return;

  throw new HostError(
    "model-on-catalog-endpoint",
    t("端点「{endpointId}」是内置目录，其上的模型由代码提供，不能{action}", {
      endpointId: String(endpointId),
      action,
    }),
    { entity: "model", endpointId },
  );
}

function assertTextModelWritable(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
  t: Translator,
): void {
  assertEndpointExists(document, model.endpointId, t);

  for (const level of asArray(model.reasoningLevels)) {
    if (typeof level === "string" && isReasoningLevel(level)) continue;
    throw new HostError(
      "model-reasoning-level-unknown",
      t("无法识别思考档位 {level}：仅支持 {levels}", {
        level: JSON.stringify(level),
        levels: REASONING_LEVELS.join(" / "),
      }),
      { entity: "model", modelId: idOf(model) },
    );
  }
}

function assertEndpointExists(
  document: Record<string, unknown>,
  endpointId: unknown,
  t: Translator,
): void {
  const id = textOf(endpointId);
  if (hasEndpoint(document, id)) return;

  throw new HostError(
    "model-endpoint-missing",
    id === undefined ? t("该模型没有指定端点") : t("配置中没有 id 为「{id}」的端点", { id }),
    { entity: "model", endpointId: id },
  );
}

function assertImageEndpoint(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
  t: Translator,
): void {
  if (hasEndpoint(document, endpointIdOf(model))) return;

  const endpointId = endpointIdOf(model);
  throw new HostError(
    "image-model-endpoint-missing",
    endpointId === undefined
      ? t("该图片模型没有指定端点")
      : t("配置中没有 id 为「{id}」的端点", { id: endpointId }),
    { entity: "imageModel", endpointId },
  );
}

function assertNotFactoryManaged(
  factory: FactoryConfigDocument,
  model: Record<string, unknown>,
  t: Translator,
): void {
  if (model.custom === true) return;
  const id = idOf(model);
  if (!factory.imageModels.some((row) => row.id === id)) return;

  throw new HostError(
    "image-model-factory-managed",
    t(
      "「{id}」是出厂内置的图片模型，不能删除：修改后会变为自定义图片模型（之后可以删除），也可以不选用它",
      { id: String(id) },
    ),
    { entity: "imageModel", imageModelId: id },
  );
}

function isReasoningLevel(level: string): boolean {
  return REASONING_LEVELS.some((known) => known === level);
}

function modelNotFound(id: string, t: Translator): HostError {
  return new HostError("model-missing", t("配置中没有 id 为「{id}」的模型", { id }), {
    entity: "model",
    modelId: id,
  });
}

function imageModelNotFound(id: string, t: Translator): HostError {
  return new HostError("image-model-missing", t("配置中没有 id 为「{id}」的图片模型", { id }), {
    entity: "imageModel",
    imageModelId: id,
  });
}

function modelIdImmutable(id: string, next: unknown, t: Translator): HostError {
  return new HostError(
    "model-id-immutable",
    t("模型「{id}」的 id 不能修改：默认项与会话行按 id 引用模型，改名会同时改变这些引用", {
      id,
    }),
    { entity: "model", modelId: id, nextId: next },
  );
}

function imageModelIdImmutable(id: string, next: unknown, t: Translator): HostError {
  return new HostError(
    "image-model-id-immutable",
    t("图片模型「{id}」的 id 不能修改：默认项按 id 引用图片模型，改名会同时改变这些引用", {
      id,
    }),
    { entity: "imageModel", imageModelId: id, nextId: next },
  );
}
