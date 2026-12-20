import { REASONING_LEVELS } from "@ai-zen/agents-core";

import { asArray, asRecord, textOf } from "../../app/document.js";
import type { FactoryConfigDocument } from "../../app/seed.js";
import { HostError } from "../../app/errors.js";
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
): ConfigPatch {
  const id = textOf(model.id);
  if (id === undefined) {
    throw new HostError(
      "invalid-params",
      "model-id-missing",
      "该模型缺少非空 id：默认项与会话行通过 id 引用模型，请提供一个 id",
      { entity: "model" },
    );
  }

  const endpointId = endpointIdOf(model);
  assertUserEndpoint(factory, endpointId, "新增");

  const models = rowsOf(document.models);
  if (models.some((row) => idOf(row) === id)) {
    throw new HostError("invalid-params", "model-exists", `已存在 id 为「${id}」的模型`, {
      entity: "model",
      modelId: id,
    });
  }

  const next: Record<string, unknown> = { ...model, id };
  assertTextModelWritable(document, next);
  return { models: [...models, next] };
}

export function updateModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
): ConfigPatch {
  const models = rowsOf(document.models);
  const found = models.find((row) => idOf(row) === id);
  if (found === undefined) throw modelNotFound(id);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw modelIdImmutable(id, patch.id);
    delete patch.id;
  }

  assertUserEndpoint(factory, endpointIdOf(found), "修改");
  const next = { ...found, ...patch };
  assertUserEndpoint(factory, endpointIdOf(next), "指向出厂端点");

  assertTextModelWritable(document, next);
  return { models: models.map((row) => (idOf(row) === id ? next : row)) };
}

export function removeModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
): ConfigPatch {
  const models = rowsOf(document.models);
  const removed = models.find((row) => idOf(row) === id);
  if (removed === undefined) throw modelNotFound(id);
  assertUserEndpoint(factory, endpointIdOf(removed), "删除");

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
): ConfigPatch {
  const models = rowsOf(document.models);
  const found = models.find((row) => idOf(row) === id);
  if (found === undefined) throw modelNotFound(id);

  const definition = factory.models.find((row) => row.id === id);
  if (definition === undefined) {
    throw new HostError(
      "not-found",
      "model-not-in-catalog",
      `「${id}」不是当前版本出厂内置的模型：没有可恢复的出厂定义`,
      { entity: "model", modelId: id },
    );
  }

  if (endpointIdOf(found) !== definition.endpointId) {
    throw new HostError(
      "invalid-params",
      "model-reset-endpoint-mismatch",
      `模型「${id}」当前位于端点「${endpointIdOf(found) ?? ""}」，而出厂定义将其放在端点「${String(definition.endpointId)}」：恢复后它会移到由代码提供的端点下`,
      { entity: "model", modelId: id, endpointId: endpointIdOf(found) },
    );
  }

  const next: Record<string, unknown> = { ...definition };
  assertEndpointExists(document, definition.endpointId);
  return { models: models.map((row) => (idOf(row) === id ? next : row)) };
}

export function createImageModel(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
): ConfigPatch {
  const id = textOf(model.id);
  if (id === undefined) {
    throw new HostError(
      "invalid-params",
      "image-model-id-missing",
      "该图片模型缺少非空 id：默认项通过 id 引用图片模型，请提供一个 id",
      { entity: "imageModel" },
    );
  }

  const imageModels = rowsOf(document.imageModels);
  if (imageModels.some((row) => idOf(row) === id)) {
    throw new HostError("invalid-params", "image-model-exists", `已存在 id 为「${id}」的图片模型`, {
      entity: "imageModel",
      imageModelId: id,
    });
  }

  const created: Record<string, unknown> = { ...model, id, custom: true };
  assertImageEndpoint(document, created);
  return { imageModels: [...imageModels, created] };
}

export function updateImageModel(
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
): ConfigPatch {
  const imageModels = rowsOf(document.imageModels);
  const found = imageModels.find((row) => idOf(row) === id);
  if (found === undefined) throw imageModelNotFound(id);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw imageModelIdImmutable(id, patch.id);
    delete patch.id;
  }

  const next: Record<string, unknown> = { ...found, ...patch, custom: true };
  assertImageEndpoint(document, next);
  return { imageModels: imageModels.map((row) => (idOf(row) === id ? next : row)) };
}

export function removeImageModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
): ConfigPatch {
  const imageModels = rowsOf(document.imageModels);
  const removed = imageModels.find((row) => idOf(row) === id);
  if (removed === undefined) throw imageModelNotFound(id);
  assertNotFactoryManaged(factory, removed);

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
): ConfigPatch {
  const imageModels = rowsOf(document.imageModels);
  const found = imageModels.find((row) => idOf(row) === id);
  if (found === undefined) throw imageModelNotFound(id);

  const definition = factory.imageModels.find((row) => row.id === id);
  if (definition === undefined) {
    throw new HostError(
      "not-found",
      "image-model-not-in-catalog",
      `「${id}」不是当前版本出厂内置的图片模型：没有可恢复的出厂定义`,
      { entity: "imageModel", imageModelId: id },
    );
  }

  const next: Record<string, unknown> = { ...definition, custom: false };
  assertImageEndpoint(document, next);
  return { imageModels: imageModels.map((row) => (idOf(row) === id ? next : row)) };
}

function assertUserEndpoint(
  factory: FactoryConfigDocument,
  endpointId: string | undefined,
  action: string,
): void {
  if (!isCatalogEndpoint(factory, endpointId)) return;

  throw new HostError(
    "invalid-params",
    "model-on-catalog-endpoint",
    `端点「${String(endpointId)}」是内置目录，其上的模型由代码提供，不能${action}`,
    { entity: "model", endpointId },
  );
}

function assertTextModelWritable(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
): void {
  assertEndpointExists(document, model.endpointId);

  for (const level of asArray(model.reasoningLevels)) {
    if (typeof level === "string" && isReasoningLevel(level)) continue;
    throw new HostError(
      "invalid-params",
      "model-reasoning-level-unknown",
      `无法识别思考档位 ${JSON.stringify(level)}：仅支持 ${REASONING_LEVELS.join(" / ")}`,
      { entity: "model", modelId: idOf(model) },
    );
  }
}

function assertEndpointExists(document: Record<string, unknown>, endpointId: unknown): void {
  const id = textOf(endpointId);
  if (hasEndpoint(document, id)) return;

  throw new HostError(
    "invalid-params",
    "model-endpoint-missing",
    id === undefined ? "该模型没有指定端点" : `配置中没有 id 为「${id}」的端点`,
    { entity: "model", endpointId: id },
  );
}

function assertImageEndpoint(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
): void {
  if (hasEndpoint(document, endpointIdOf(model))) return;

  const endpointId = endpointIdOf(model);
  throw new HostError(
    "invalid-params",
    "image-model-endpoint-missing",
    endpointId === undefined ? "该图片模型没有指定端点" : `配置中没有 id 为「${endpointId}」的端点`,
    { entity: "imageModel", endpointId },
  );
}

function assertNotFactoryManaged(
  factory: FactoryConfigDocument,
  model: Record<string, unknown>,
): void {
  if (model.custom === true) return;
  const id = idOf(model);
  if (!factory.imageModels.some((row) => row.id === id)) return;

  throw new HostError(
    "invalid-params",
    "image-model-factory-managed",
    `「${String(id)}」是出厂内置的图片模型，不能删除：修改后会变为自定义图片模型（之后可以删除），也可以不选用它`,
    { entity: "imageModel", imageModelId: id },
  );
}

function isReasoningLevel(level: string): boolean {
  return REASONING_LEVELS.some((known) => known === level);
}

function modelNotFound(id: string): HostError {
  return new HostError("not-found", "model-missing", `配置中没有 id 为「${id}」的模型`, {
    entity: "model",
    modelId: id,
  });
}

function imageModelNotFound(id: string): HostError {
  return new HostError("not-found", "image-model-missing", `配置中没有 id 为「${id}」的图片模型`, {
    entity: "imageModel",
    imageModelId: id,
  });
}

function modelIdImmutable(id: string, next: unknown): HostError {
  return new HostError(
    "invalid-params",
    "model-id-immutable",
    `模型「${id}」的 id 不能修改：默认项与会话行按 id 引用模型，改名会同时改变这些引用`,
    { entity: "model", modelId: id, nextId: next },
  );
}

function imageModelIdImmutable(id: string, next: unknown): HostError {
  return new HostError(
    "invalid-params",
    "image-model-id-immutable",
    `图片模型「${id}」的 id 不能修改：默认项按 id 引用图片模型，改名会同时改变这些引用`,
    { entity: "imageModel", imageModelId: id, nextId: next },
  );
}
