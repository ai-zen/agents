import { asArray, asRecord, textOf } from "../../app/document.js";
import { HostError } from "../../link/hostError.js";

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
): ConfigPatch {
  const id = textOf(endpoint.id);
  if (id === undefined) {
    throw new HostError(
      "invalid-params",
      "endpoint-id-missing",
      "这一条端点缺一个非空的 id：模型按 id 指到自己的端点，得给一个",
      { entity: "endpoint" },
    );
  }

  const endpoints = endpointsOf(document);
  if (endpoints.some((row) => idOf(row) === id)) {

    throw new HostError("invalid-params", "endpoint-exists", `已经有 id 为「${id}」的端点了`, {
      entity: "endpoint",
      endpointId: id,
    });
  }

  return { endpoints: [...endpoints, { ...endpoint, id }] };
}

export function updateEndpoint(
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
): ConfigPatch {
  const endpoints = endpointsOf(document);
  const index = endpoints.findIndex((row) => idOf(row) === id);
  if (index < 0) throw notFound(id);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) {
      throw new HostError(
        "invalid-params",
        "endpoint-id-immutable",
        `端点「${id}」的 id 不能改：模型按 id 指到自己的端点，改名会让它们一起悄悄改指`,
        { entity: "endpoint", endpointId: id, nextId: patch.id },
      );
    }
    delete patch.id;
  }

  const next = { ...endpoints[index], ...patch };
  const firstModel = firstKeyDefaultModel(document, id, change.apiKey);
  return {
    endpoints: endpoints.map((row, at) => (at === index ? next : row)),
    ...(firstModel === undefined ? {} : { defaultModel: firstModel }),
  };
}

export function removeEndpoint(document: Record<string, unknown>, id: string): ConfigPatch {
  const endpoints = endpointsOf(document);
  if (!endpoints.some((row) => idOf(row) === id)) throw notFound(id);

  const models = idsOn(document.models, id);
  const imageModels = idsOn(document.imageModels, id);
  if (models.length > 0 || imageModels.length > 0) {
    const hanging: string[] = [];
    if (models.length > 0) hanging.push(`模型 ${models.join(" / ")}`);
    if (imageModels.length > 0) hanging.push(`图片模型 ${imageModels.join(" / ")}`);

    throw new HostError(
      "invalid-params",
      "endpoint-in-use",
      `端点「${id}」上还挂着 ${hanging.join(" 和 ")}：先把它们换到别的端点上去，或者把它们删掉`,
      { entity: "endpoint", endpointId: id, models, imageModels },
    );
  }

  return { endpoints: endpoints.filter((row) => idOf(row) !== id) };
}

function firstKeyDefaultModel(
  document: Record<string, unknown>,
  endpointId: string,
  apiKey: unknown,
): string | undefined {
  if (typeof apiKey !== "string" || apiKey.trim() === "") return undefined;
  const current = textOf(document.defaultModel);
  if (current !== undefined) return undefined;

  const primary = asArray(document.models)
    .map((row) => asRecord(row))
    .find((model) => textOf(model.endpointId) === endpointId && model.primary === true);
  return primary === undefined ? undefined : textOf(primary.id);
}

function idsOn(value: unknown, endpointId: string): string[] {
  return asArray(value)
    .map((row) => asRecord(row))
    .filter((row) => textOf(row.endpointId) === endpointId)
    .map((row) => textOf(row.id))
    .filter((id): id is string => id !== undefined);
}

function notFound(id: string): HostError {
  return new HostError("not-found", "endpoint-missing", `配置里没有 id 为「${id}」的端点`, {
    entity: "endpoint",
    endpointId: id,
  });
}
