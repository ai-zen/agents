import { REASONING_LEVELS } from "@ai-zen/agents-core";

import { asArray, asRecord, textOf } from "../../app/document.js";
import type { FactoryConfigDocument } from "../../app/seed.js";
import { HostError } from "../../link/hostError.js";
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
      "这一条模型缺一个非空的 id：默认项与会话行都按 id 指到它，得给一个",
      { entity: "model" },
    );
  }

  const endpointId = endpointIdOf(model);
  assertUserEndpoint(factory, endpointId, "新增");

  const models = rowsOf(document.models);
  if (models.some((row) => idOf(row) === id)) {
    throw new HostError("invalid-params", "model-exists", `已经有 id 为「${id}」的模型了`, {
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
  assertUserEndpoint(factory, endpointIdOf(next), "改指到出厂端点上");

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
      `「${id}」不是这一版出厂带的模型：没有出厂定义可以恢复`,
      { entity: "model", modelId: id },
    );
  }

  if (endpointIdOf(found) !== definition.endpointId) {
    throw new HostError(
      "invalid-params",
      "model-reset-endpoint-mismatch",
      `模型「${id}」现在挂在端点「${endpointIdOf(found) ?? ""}」上，出厂定义把它放在「${String(definition.endpointId)}」：恢复会把它挪到一个模型由代码提供的端点上`,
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
      "这一条图片模型缺一个非空的 id：默认项按 id 指到它，得给一个",
      { entity: "imageModel" },
    );
  }

  const imageModels = rowsOf(document.imageModels);
  if (imageModels.some((row) => idOf(row) === id)) {
    throw new HostError(
      "invalid-params",
      "image-model-exists",
      `已经有 id 为「${id}」的图片模型了`,
      { entity: "imageModel", imageModelId: id },
    );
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
      `「${id}」不是这一版出厂带的图片模型：没有出厂定义可以恢复`,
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
    `端点「${String(endpointId)}」是内置目录，它上面的模型由代码提供，不能${action}`,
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
      `认不出思考档位 ${JSON.stringify(level)}：内核只认 ${REASONING_LEVELS.join(" / ")}`,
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
    id === undefined ? "这一条模型没有写端点" : `配置里没有 id 为「${id}」的端点`,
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
    endpointId === undefined
      ? "这一条图片模型没有写端点"
      : `配置里没有 id 为「${endpointId}」的端点`,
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
    `「${String(id)}」是出厂带的图片模型，不能删：改它一下它就成了你自己的（之后随便删），或者干脆不选它`,
    { entity: "imageModel", imageModelId: id },
  );
}

function isReasoningLevel(level: string): boolean {
  return REASONING_LEVELS.some((known) => known === level);
}

function modelNotFound(id: string): HostError {
  return new HostError("not-found", "model-missing", `配置里没有 id 为「${id}」的模型`, {
    entity: "model",
    modelId: id,
  });
}

function imageModelNotFound(id: string): HostError {
  return new HostError("not-found", "image-model-missing", `配置里没有 id 为「${id}」的图片模型`, {
    entity: "imageModel",
    imageModelId: id,
  });
}

function modelIdImmutable(id: string, next: unknown): HostError {
  return new HostError(
    "invalid-params",
    "model-id-immutable",
    `模型「${id}」的 id 不能改：默认项与会话行都按 id 指到它，改名会让它们一起悄悄改指`,
    { entity: "model", modelId: id, nextId: next },
  );
}

function imageModelIdImmutable(id: string, next: unknown): HostError {
  return new HostError(
    "invalid-params",
    "image-model-id-immutable",
    `图片模型「${id}」的 id 不能改：默认项按 id 指到它，改名会让它们一起悄悄改指`,
    { entity: "imageModel", imageModelId: id, nextId: next },
  );
}
