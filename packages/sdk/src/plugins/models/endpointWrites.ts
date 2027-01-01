import { asArray, asRecord, textOf } from "../../app/document.js";
import { findById, findIndexById, idOf, removeById, replaceById, rowsOf } from "./writeHelpers.js";
import { HostError } from "../../app/errors.js";
import type { Translator } from "../../app/translator/index.js";

export type ConfigPatch = Readonly<Record<string, unknown>>;

export function createEndpoint(
  document: Record<string, unknown>,
  endpoint: Record<string, unknown>,
  t: Translator,
): ConfigPatch {
  const id = textOf(endpoint.id);
  if (id === undefined) {
    throw new HostError(
      "endpoint-id-missing",
      t("This endpoint has no non-empty id: models refer to endpoints by id, so provide one"),
      { entity: "endpoint" },
    );
  }

  const endpoints = rowsOf(document.endpoints);
  if (findById(endpoints, id) !== undefined) {
    throw new HostError("endpoint-exists", t('An endpoint with id "{id}" already exists', { id }), {
      entity: "endpoint",
      endpoint_id: id,
    });
  }

  return { endpoints: [...endpoints, { ...endpoint, id }] };
}

export function updateEndpoint(
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
  t: Translator,
): ConfigPatch {
  const endpoints = rowsOf(document.endpoints);
  const index = findIndexById(endpoints, id);
  if (index < 0) throw notFound(id, t);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) {
      throw new HostError(
        "endpoint-id-immutable",
        t(
          'The id of endpoint "{id}" cannot be changed: models refer to endpoints by id, so renaming it would change those references',
          { id },
        ),
        { entity: "endpoint", endpoint_id: id, nextId: patch.id },
      );
    }
    delete patch.id;
  }

  const next = { ...endpoints[index], ...patch };
  const firstModel = firstKeyDefaultModel(document, id, change.api_key);
  return {
    endpoints: replaceById(endpoints, id, next),
    ...(firstModel === undefined ? {} : { default_model: firstModel }),
  };
}

export function removeEndpoint(
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const endpoints = rowsOf(document.endpoints);
  if (!endpoints.some((row) => idOf(row) === id)) throw notFound(id, t);

  const models = idsOn(document.text_models, id);
  const image_models = idsOn(document.image_models, id);
  if (models.length > 0 || image_models.length > 0) {
    const message =
      models.length > 0 && image_models.length > 0
        ? t(
            'Endpoint "{id}" is still referenced by model {models}, image model {image_models}: point them at another endpoint first, or delete them',
            {
              id,
              models: models.join(" / "),
              image_models: image_models.join(" / "),
            },
          )
        : models.length > 0
          ? t(
              'Endpoint "{id}" is still referenced by model {ids}: point them at another endpoint first, or delete them',
              { id, ids: models.join(" / ") },
            )
          : t(
              'Endpoint "{id}" is still referenced by image model {ids}: point them at another endpoint first, or delete them',
              { id, ids: image_models.join(" / ") },
            );

    throw new HostError("endpoint-in-use", message, {
      entity: "endpoint",
      endpoint_id: id,
      models,
      image_models,
    });
  }

  return { endpoints: removeById(endpoints, id) };
}

function firstKeyDefaultModel(
  document: Record<string, unknown>,
  endpoint_id: string,
  api_key: unknown,
): string | undefined {
  if (typeof api_key !== "string" || api_key.trim() === "") return undefined;
  const current = textOf(document.default_model);
  if (current !== undefined) return undefined;

  const primary = asArray(document.text_models)
    .map((row) => asRecord(row))
    .find((model) => textOf(model.endpoint_id) === endpoint_id && model.primary === true);
  return primary === undefined ? undefined : textOf(primary.id);
}

function idsOn(value: unknown, endpoint_id: string): string[] {
  return asArray(value)
    .map((row) => asRecord(row))
    .filter((row) => textOf(row.endpoint_id) === endpoint_id)
    .map((row) => textOf(row.id))
    .filter((id): id is string => id !== undefined);
}

function notFound(id: string, t: Translator): HostError {
  return new HostError(
    "endpoint-missing",
    t('The configuration has no endpoint with id "{id}"', { id }),
    {
      entity: "endpoint",
      endpoint_id: id,
    },
  );
}
