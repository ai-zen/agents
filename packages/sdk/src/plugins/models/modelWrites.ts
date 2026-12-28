import { REASONING_LEVELS } from "@ai-zen/agents-core";

import { asArray, asRecord, textOf } from "../../app/document.js";
import type { FactoryModelsDocument, FactorySettingsDocument } from "../../app/seed.js";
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
  return textOf(row.endpoint_id);
}

function isCatalogEndpoint(
  factory: FactoryModelsDocument,
  endpoint_id: string | undefined,
): boolean {
  if (endpoint_id === undefined) return false;
  return factory.endpoints.some((endpoint) => endpoint.id === endpoint_id);
}

function hasEndpoint(document: Record<string, unknown>, endpoint_id: string | undefined): boolean {
  if (endpoint_id === undefined) return false;
  return rowsOf(document.endpoints).some((row) => idOf(row) === endpoint_id);
}

export function createModel(
  factory: FactoryModelsDocument,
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

  const endpoint_id = endpointIdOf(model);
  assertUserEndpoint(factory, endpoint_id, t("新增"), t);

  const models = rowsOf(document.text_models);
  if (models.some((row) => idOf(row) === id)) {
    throw new HostError("model-exists", t("已存在 id 为「{id}」的模型", { id }), {
      entity: "model",
      model_id: id,
    });
  }

  const next: Record<string, unknown> = { ...model, id };
  assertTextModelWritable(document, next, t);
  return { text_models: [...models, next] };
}

export function updateModel(
  factory: FactoryModelsDocument,
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
  t: Translator,
): ConfigPatch {
  const models = rowsOf(document.text_models);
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
  return { text_models: models.map((row) => (idOf(row) === id ? next : row)) };
}

export function removeModel(
  factory: FactoryModelsDocument,
  defaults: FactorySettingsDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const models = rowsOf(document.text_models);
  const removed = models.find((row) => idOf(row) === id);
  if (removed === undefined) throw modelNotFound(id, t);
  assertUserEndpoint(factory, endpointIdOf(removed), t("删除"), t);

  const removedEndpointId = endpointIdOf(removed);
  const remaining = models.filter((row) => idOf(row) !== id);

  const replacement = remaining.find((row) => endpointIdOf(row) === removedEndpointId);
  const replacementId = replacement === undefined ? undefined : idOf(replacement);

  const patch: Record<string, unknown> = { text_models: remaining };
  for (const field of ["default_model", "naming_model"] as const) {
    if (textOf(document[field]) === id) patch[field] = replacementId;
  }
  if (textOf(document.default_migration_model) === id) {
    patch.default_migration_model = replacementId ?? defaults.default_migration_model;
  }
  return patch;
}

export function resetModel(
  factory: FactoryModelsDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const models = rowsOf(document.text_models);
  const found = models.find((row) => idOf(row) === id);
  if (found === undefined) throw modelNotFound(id, t);

  const definition = factory.text_models.find((row) => row.id === id);
  if (definition === undefined) {
    throw new HostError(
      "model-not-in-catalog",
      t("「{id}」不是当前版本出厂内置的模型：没有可恢复的出厂定义", { id }),
      { entity: "model", model_id: id },
    );
  }

  if (endpointIdOf(found) !== definition.endpoint_id) {
    throw new HostError(
      "model-reset-endpoint-mismatch",
      t(
        "模型「{id}」当前位于端点「{current}」，而出厂定义将其放在端点「{catalog}」：恢复后它会移到由代码提供的端点下",
        { id, current: endpointIdOf(found) ?? "", catalog: String(definition.endpoint_id) },
      ),
      { entity: "model", model_id: id, endpoint_id: endpointIdOf(found) },
    );
  }

  const next: Record<string, unknown> = { ...definition };
  assertEndpointExists(document, definition.endpoint_id, t);
  return { text_models: models.map((row) => (idOf(row) === id ? next : row)) };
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

  const image_models = rowsOf(document.image_models);
  if (image_models.some((row) => idOf(row) === id)) {
    throw new HostError("image-model-exists", t("已存在 id 为「{id}」的图片模型", { id }), {
      entity: "imageModel",
      image_model_id: id,
    });
  }

  const created: Record<string, unknown> = { ...model, id };
  assertImageEndpoint(document, created, t);
  return { image_models: [...image_models, created] };
}

export function updateImageModel(
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
  t: Translator,
): ConfigPatch {
  const image_models = rowsOf(document.image_models);
  const found = image_models.find((row) => idOf(row) === id);
  if (found === undefined) throw imageModelNotFound(id, t);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw imageModelIdImmutable(id, patch.id, t);
    delete patch.id;
  }

  const next: Record<string, unknown> = { ...found, ...patch };
  assertImageEndpoint(document, next, t);
  return { image_models: image_models.map((row) => (idOf(row) === id ? next : row)) };
}

export function removeImageModel(
  factory: FactoryModelsDocument,
  defaults: FactorySettingsDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const image_models = rowsOf(document.image_models);
  const removed = image_models.find((row) => idOf(row) === id);
  if (removed === undefined) throw imageModelNotFound(id, t);

  const removedEndpointId = endpointIdOf(removed);
  const remaining = image_models.filter((row) => idOf(row) !== id);
  const replacement = remaining.find((row) => endpointIdOf(row) === removedEndpointId);

  const patch: Record<string, unknown> = { image_models: remaining };
  if (textOf(document.default_image_model) === id) {
    patch.default_image_model =
      replacement === undefined ? defaults.default_image_model : idOf(replacement);
  }
  return patch;
}

export function resetImageModel(
  factory: FactoryModelsDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const image_models = rowsOf(document.image_models);
  const found = image_models.find((row) => idOf(row) === id);
  if (found === undefined) throw imageModelNotFound(id, t);

  const definition = factory.image_models.find((row) => row.id === id);
  if (definition === undefined) {
    throw new HostError(
      "image-model-not-in-catalog",
      t("「{id}」不是当前版本出厂内置的图片模型：没有可恢复的出厂定义", { id }),
      { entity: "imageModel", image_model_id: id },
    );
  }

  const next: Record<string, unknown> = { ...definition };
  assertImageEndpoint(document, next, t);
  return { image_models: image_models.map((row) => (idOf(row) === id ? next : row)) };
}

function assertUserEndpoint(
  factory: FactoryModelsDocument,
  endpoint_id: string | undefined,
  action: string,
  t: Translator,
): void {
  if (!isCatalogEndpoint(factory, endpoint_id)) return;

  throw new HostError(
    "model-on-catalog-endpoint",
    t("端点「{endpoint_id}」是内置目录，其上的模型由代码提供，不能{action}", {
      endpoint_id: String(endpoint_id),
      action,
    }),
    { entity: "model", endpoint_id },
  );
}

function assertTextModelWritable(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
  t: Translator,
): void {
  assertEndpointExists(document, model.endpoint_id, t);

  for (const level of asArray(model.reasoning_levels)) {
    if (typeof level === "string" && isReasoningLevel(level)) continue;
    throw new HostError(
      "model-reasoning-level-unknown",
      t("无法识别思考档位 {level}：仅支持 {levels}", {
        level: JSON.stringify(level),
        levels: REASONING_LEVELS.join(" / "),
      }),
      { entity: "model", model_id: idOf(model) },
    );
  }
}

function assertEndpointExists(
  document: Record<string, unknown>,
  endpoint_id: unknown,
  t: Translator,
): void {
  const id = textOf(endpoint_id);
  if (hasEndpoint(document, id)) return;

  throw new HostError(
    "model-endpoint-missing",
    id === undefined ? t("该模型没有指定端点") : t("配置中没有 id 为「{id}」的端点", { id }),
    { entity: "model", endpoint_id: id },
  );
}

function assertImageEndpoint(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
  t: Translator,
): void {
  if (hasEndpoint(document, endpointIdOf(model))) return;

  const endpoint_id = endpointIdOf(model);
  throw new HostError(
    "image-model-endpoint-missing",
    endpoint_id === undefined
      ? t("该图片模型没有指定端点")
      : t("配置中没有 id 为「{id}」的端点", { id: endpoint_id }),
    { entity: "imageModel", endpoint_id },
  );
}


function isReasoningLevel(level: string): boolean {
  return REASONING_LEVELS.some((known) => known === level);
}

function modelNotFound(id: string, t: Translator): HostError {
  return new HostError("model-missing", t("配置中没有 id 为「{id}」的模型", { id }), {
    entity: "model",
    model_id: id,
  });
}

function imageModelNotFound(id: string, t: Translator): HostError {
  return new HostError("image-model-missing", t("配置中没有 id 为「{id}」的图片模型", { id }), {
    entity: "imageModel",
    image_model_id: id,
  });
}

function modelIdImmutable(id: string, next: unknown, t: Translator): HostError {
  return new HostError(
    "model-id-immutable",
    t("模型「{id}」的 id 不能修改：默认项与会话行按 id 引用模型，改名会同时改变这些引用", {
      id,
    }),
    { entity: "model", model_id: id, nextId: next },
  );
}

function imageModelIdImmutable(id: string, next: unknown, t: Translator): HostError {
  return new HostError(
    "image-model-id-immutable",
    t("图片模型「{id}」的 id 不能修改：默认项按 id 引用图片模型，改名会同时改变这些引用", {
      id,
    }),
    { entity: "imageModel", image_model_id: id, nextId: next },
  );
}
