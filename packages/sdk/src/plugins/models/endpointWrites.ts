import { asArray, asRecord, textOf } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import type { Translator } from "../../app/translator/index.js";

export type ConfigPatch = Readonly<Record<string, unknown>>;

function endpointsOf(document: Record<string, unknown>): readonly Record<string, unknown>[] {
  return asArray(document.endpoints).map((row) => asRecord(row));
}

function idOf(row: Record<string, unknown>): string | undefined {
  return textOf(row.id);
}

export function createEndpoint(
  document: Record<string, unknown>,
  endpoint: Record<string, unknown>,
  t: Translator,
): ConfigPatch {
  const id = textOf(endpoint.id);
  if (id === undefined) {
    throw new HostError(
      "endpoint-id-missing",
      t("该端点缺少非空 id：模型通过 id 引用端点，请提供一个 id"),
      { entity: "endpoint" },
    );
  }

  const endpoints = endpointsOf(document);
  if (endpoints.some((row) => idOf(row) === id)) {
    throw new HostError("endpoint-exists", t("已存在 id 为「{id}」的端点", { id }), {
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
  const endpoints = endpointsOf(document);
  const index = endpoints.findIndex((row) => idOf(row) === id);
  if (index < 0) throw notFound(id, t);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) {
      throw new HostError(
        "endpoint-id-immutable",
        t("端点「{id}」的 id 不能修改：模型按 id 引用端点，改名会同时改变这些引用", { id }),
        { entity: "endpoint", endpoint_id: id, nextId: patch.id },
      );
    }
    delete patch.id;
  }

  const next = { ...endpoints[index], ...patch };
  const firstModel = firstKeyDefaultModel(document, id, change.api_key);
  return {
    endpoints: endpoints.map((row, at) => (at === index ? next : row)),
    ...(firstModel === undefined ? {} : { default_model: firstModel }),
  };
}

export function removeEndpoint(
  document: Record<string, unknown>,
  id: string,
  t: Translator,
): ConfigPatch {
  const endpoints = endpointsOf(document);
  if (!endpoints.some((row) => idOf(row) === id)) throw notFound(id, t);

  const models = idsOn(document.text_models, id);
  const image_models = idsOn(document.image_models, id);
  if (models.length > 0 || image_models.length > 0) {
    const hanging: string[] = [];
    if (models.length > 0) {
      hanging.push(t("模型 {ids}", { ids: models.join(" / ") }));
    }
    if (image_models.length > 0) {
      hanging.push(t("图片模型 {ids}", { ids: image_models.join(" / ") }));
    }

    throw new HostError(
      "endpoint-in-use",
      t("端点「{id}」仍被 {holders} 引用：请先将它们改到其他端点，或删除它们", {
        id,
        holders: hanging.join(t("、")),
      }),
      { entity: "endpoint", endpoint_id: id, models, image_models },
    );
  }

  return { endpoints: endpoints.filter((row) => idOf(row) !== id) };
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
  return new HostError("endpoint-missing", t("配置中没有 id 为「{id}」的端点", { id }), {
    entity: "endpoint",
    endpoint_id: id,
  });
}
