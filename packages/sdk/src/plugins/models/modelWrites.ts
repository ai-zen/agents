import { REASONING_LEVELS } from "@ai-zen/agents-core";

import { asArray, textOf } from "../../app/document.js";
import { endpointIdOf, findById, idOf, removeById, replaceById, rowsOf } from "./writeHelpers.js";
import type { FactoryModelsDocument, FactorySettingsDocument } from "../../app/seed.js";
import { HostError } from "../../app/errors.js";
import type { Translator } from "../../app/translator/index.js";
import type { ConfigPatch } from "./endpointWrites.js";

function isCatalogEndpoint(
  factory: FactoryModelsDocument,
  endpoint_id: string | undefined,
): boolean {
  if (endpoint_id === undefined) return false;
  return factory.endpoints.some((endpoint) => endpoint.id === endpoint_id);
}

function hasEndpoint(document: Record<string, unknown>, endpoint_id: string | undefined): boolean {
  if (endpoint_id === undefined) return false;
  return findById(rowsOf(document.endpoints), endpoint_id) !== undefined;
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
      t(
        "This model has no non-empty id: the defaults and session rows refer to models by id, so provide one",
      ),
      { entity: "model" },
    );
  }

  const endpoint_id = endpointIdOf(model);
  assertUserEndpoint(factory, endpoint_id, t("be added"), t);

  const models = rowsOf(document.text_models);
  if (models.some((row) => idOf(row) === id)) {
    throw new HostError("model-exists", t('A model with id "{id}" already exists', { id }), {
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
  const found = findById(models, id);
  if (found === undefined) throw modelNotFound(id, t);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw modelIdImmutable(id, patch.id, t);
    delete patch.id;
  }

  assertUserEndpoint(factory, endpointIdOf(found), t("be modified"), t);
  const next = { ...found, ...patch };
  assertUserEndpoint(factory, endpointIdOf(next), t("be pointed at a factory endpoint"), t);

  assertTextModelWritable(document, next, t);
  return { text_models: replaceById(models, id, next) };
}

export function removeModel(
  factory: FactoryModelsDocument,
  defaults: FactorySettingsDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const models = rowsOf(document.text_models);
  const removed = findById(models, id);
  if (removed === undefined) throw modelNotFound(id, t);
  assertUserEndpoint(factory, endpointIdOf(removed), t("be deleted"), t);

  const removedEndpointId = endpointIdOf(removed);
  const remaining = removeById(models, id);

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
  const found = findById(models, id);
  if (found === undefined) throw modelNotFound(id, t);

  const definition = factory.text_models.find((row) => row.id === id);
  if (definition === undefined) {
    throw new HostError(
      "model-not-in-catalog",
      t(
        '"{id}" is not a model built into this version: there is no factory definition to restore',
        { id },
      ),
      { entity: "model", model_id: id },
    );
  }

  if (endpointIdOf(found) !== definition.endpoint_id) {
    throw new HostError(
      "model-reset-endpoint-mismatch",
      t(
        'Model "{id}" is currently on endpoint "{current}", while the factory definition puts it on endpoint "{catalog}": restoring it would move it under the endpoint provided by code',
        { id, current: endpointIdOf(found) ?? "", catalog: String(definition.endpoint_id) },
      ),
      { entity: "model", model_id: id, endpoint_id: endpointIdOf(found) },
    );
  }

  const next: Record<string, unknown> = { ...definition };
  assertEndpointExists(document, definition.endpoint_id, t);
  return { text_models: replaceById(models, id, next) };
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
      t(
        "This image model has no non-empty id: the defaults refer to image models by id, so provide one",
      ),
      { entity: "imageModel" },
    );
  }

  const image_models = rowsOf(document.image_models);
  if (findById(image_models, id) !== undefined) {
    throw new HostError(
      "image-model-exists",
      t('An image model with id "{id}" already exists', { id }),
      {
        entity: "imageModel",
        image_model_id: id,
      },
    );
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
  const found = findById(image_models, id);
  if (found === undefined) throw imageModelNotFound(id, t);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw imageModelIdImmutable(id, patch.id, t);
    delete patch.id;
  }

  const next: Record<string, unknown> = { ...found, ...patch };
  assertImageEndpoint(document, next, t);
  return { image_models: replaceById(image_models, id, next) };
}

export function removeImageModel(
  defaults: FactorySettingsDocument,
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const image_models = rowsOf(document.image_models);
  const removed = findById(image_models, id);
  if (removed === undefined) throw imageModelNotFound(id, t);

  const removedEndpointId = endpointIdOf(removed);
  const remaining = removeById(image_models, id);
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
      t(
        '"{id}" is not an image model built into this version: there is no factory definition to restore',
        { id },
      ),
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
    t(
      'Endpoint "{endpoint_id}" is a built-in catalog endpoint whose models are provided by code and cannot {action}',
      {
        endpoint_id: String(endpoint_id),
        action,
      },
    ),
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
      t("Unrecognized thinking level {level}: only {levels} are supported", {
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
    id === undefined
      ? t("This model names no endpoint")
      : t('The configuration has no endpoint with id "{id}"', { id }),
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
      ? t("This image model names no endpoint")
      : t('The configuration has no endpoint with id "{id}"', { id: endpoint_id }),
    { entity: "imageModel", endpoint_id },
  );
}

function isReasoningLevel(level: string): boolean {
  return REASONING_LEVELS.some((known) => known === level);
}

function modelNotFound(id: string, t: Translator): HostError {
  return new HostError(
    "model-missing",
    t('The configuration has no model with id "{id}"', { id }),
    {
      entity: "model",
      model_id: id,
    },
  );
}

function imageModelNotFound(id: string, t: Translator): HostError {
  return new HostError(
    "image-model-missing",
    t('The configuration has no image model with id "{id}"', { id }),
    {
      entity: "imageModel",
      image_model_id: id,
    },
  );
}

function modelIdImmutable(id: string, next: unknown, t: Translator): HostError {
  return new HostError(
    "model-id-immutable",
    t(
      'The id of model "{id}" cannot be changed: the defaults and session rows refer to models by id, so renaming it would change those references',
      {
        id,
      },
    ),
    { entity: "model", model_id: id, nextId: next },
  );
}

function imageModelIdImmutable(id: string, next: unknown, t: Translator): HostError {
  return new HostError(
    "image-model-id-immutable",
    t(
      'The id of image model "{id}" cannot be changed: the defaults refer to image models by id, so renaming it would change those references',
      {
        id,
      },
    ),
    { entity: "imageModel", image_model_id: id, nextId: next },
  );
}
