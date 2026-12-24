import { asArray, asRecord, reportUnknownKeys, textOf } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import type { EndpointRow, ImageModelRow, TextModelRow } from "./records.js";

export type CatalogGroup = "endpoints" | "textModels" | "imageModels";

export const CATALOG_GROUPS: readonly CatalogGroup[] = ["endpoints", "textModels", "imageModels"];

export const ENDPOINT_FIELDS = [
  "id",
  "name",
  "apiKey",
  "baseUrl",
  "description",
  "capabilities",
  "headers",
  "providerSessionHeader",
] as const;

export const TEXT_MODEL_FIELDS = [
  "id",
  "name",
  "endpointId",
  "modelName",
  "family",
  "vision",
  "reasoningLevels",
  "defaultParams",
  "contextWindow",
  "maxOutputTokens",
  "reasoningVisibility",
  "primary",
  "description",
] as const;

export const IMAGE_MODEL_FIELDS = [
  "id",
  "name",
  "endpointId",
  "modelName",
  "defaultSize",
  "defaultQuality",
  "custom",
] as const;

const REASONING_VISIBILITIES = ["text", "summary", "encrypted"] as const;

export function readTextModel(
  value: unknown,
  log: Log,
  t: Translator = passThrough,
): TextModelRow | undefined {
  const raw = asRecord(value);
  const id = textOf(raw.id);
  if (id === undefined) return undefined;
  const contextWindow = positiveOf(raw.contextWindow);
  const maxOutputTokens = positiveOf(raw.maxOutputTokens);
  const reasoningVisibility = visibilityOf(raw.reasoningVisibility, id, log, t);
  return {
    id,
    name: textOf(raw.name) ?? id,
    endpointId: textOf(raw.endpointId) ?? "",
    modelName: textOf(raw.modelName) ?? id,
    family: textOf(raw.family) ?? "",
    vision: raw.vision === true,
    reasoningLevels: asArray(raw.reasoningLevels).filter(
      (level): level is string => typeof level === "string",
    ),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(reasoningVisibility === undefined ? {} : { reasoningVisibility }),
    defaultParams: defaultParamsOf(raw.defaultParams, id, log, t),
  };
}

export function readImageModel(value: unknown): ImageModelRow | undefined {
  const raw = asRecord(value);
  const id = textOf(raw.id);
  if (id === undefined) return undefined;
  const defaultSize = textOf(raw.defaultSize);
  const defaultQuality = textOf(raw.defaultQuality);
  return {
    id,
    name: textOf(raw.name) ?? id,
    endpointId: textOf(raw.endpointId) ?? "",
    modelName: textOf(raw.modelName) ?? id,
    ...(defaultSize === undefined ? {} : { defaultSize }),
    ...(defaultQuality === undefined ? {} : { defaultQuality }),
  };
}

export function readEndpoint(
  value: unknown,
  log: Log,
  t: Translator = passThrough,
): EndpointRow | undefined {
  const raw = asRecord(value);
  const id = textOf(raw.id);
  if (id === undefined) return undefined;
  const providerSessionHeader = endpointSessionHeaderOf(raw.providerSessionHeader, id, log, t);
  return {
    id,
    name: textOf(raw.name) ?? id,
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
    baseUrl: textOf(raw.baseUrl) ?? "",
    description: textOf(raw.description) ?? "",
    capabilities: { filesApi: asRecord(raw.capabilities).filesApi === true },
    headers: endpointHeadersOf(raw.headers, id, log, t),
    ...(providerSessionHeader === undefined ? {} : { providerSessionHeader }),
  };
}

export function reportUnknownCatalogFields(
  rows: {
    readonly endpoints: readonly Readonly<Record<string, unknown>>[];
    readonly textModels: readonly Readonly<Record<string, unknown>>[];
    readonly imageModels: readonly Readonly<Record<string, unknown>>[];
  },
  previous: ReadonlySet<string>,
  log: Log,
  t: Translator = passThrough,
): ReadonlySet<string> {
  const said = new Set<string>();
  reportUnknownOf("endpoints", rows.endpoints, ENDPOINT_FIELDS, previous, said, log, t);
  reportUnknownOf("textModels", rows.textModels, TEXT_MODEL_FIELDS, previous, said, log, t);
  reportUnknownOf("imageModels", rows.imageModels, IMAGE_MODEL_FIELDS, previous, said, log, t);
  return said;
}

function reportUnknownOf(
  group: CatalogGroup,
  rows: readonly Readonly<Record<string, unknown>>[],
  known: readonly string[],
  previous: ReadonlySet<string>,
  said: Set<string>,
  log: Log,
  t: Translator,
): void {
  const items = rows.flatMap((raw, at) => {
    const id = textOf(raw.id);
    if (id === undefined) return [];
    return Object.keys(raw)
      .filter((key) => !known.includes(key))
      .map((key) => ({ at, id, key, cell: `${group}/${id}/${key}` }));
  });
  const current = reportUnknownKeys(
    items,
    previous,
    (item) => item.cell,
    (item) => {
      log.warn(
        t("无法读取「{id}」的 {cell}：是未知字段，已忽略", {
          id: item.id,
          cell: `${group}[${item.at}].${item.key}`,
        }),
      );
    },
  );
  for (const cell of current) said.add(cell);
}

function visibilityOf(
  value: unknown,
  modelId: string,
  log: Log,
  t: Translator,
): "text" | "summary" | "encrypted" | undefined {
  if (value === undefined || value === null) return undefined;
  if (isOneOf(value, REASONING_VISIBILITIES)) return value;
  log.warn(
    t(
      "无法使用模型「{modelId}」的「reasoningVisibility」：该字段只取 {allowed} 之一，因此该模型不声明推理可见性（写入的是 {wrote}）",
      {
        modelId,
        allowed: REASONING_VISIBILITIES.join("、"),
        wrote: JSON.stringify(value),
      },
    ),
  );
  return undefined;
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function positiveOf(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

function endpointHeadersOf(
  value: unknown,
  endpointId: string,
  log: Log,
  t: Translator,
): Readonly<Record<string, string>> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    log.warn(
      t(
        "无法使用端点「{endpointId}」的「headers」：配置写入的不是对象，因此该端点的请求不带这些请求头",
        {
          endpointId,
        },
      ),
    );
    return {};
  }
  const headers: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry !== "string") {
      log.warn(
        t("无法使用端点「{endpointId}」的请求头「{key}」：该值不是字符串，因此不发送该请求头", {
          endpointId,
          key,
        }),
      );
      continue;
    }
    headers[key] = entry;
  }
  return headers;
}

function endpointSessionHeaderOf(
  value: unknown,
  endpointId: string,
  log: Log,
  t: Translator,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value === "" ? undefined : value;
  log.warn(
    t(
      "无法使用端点「{endpointId}」的「providerSessionHeader」：配置写入的是 {kind}，不是请求头名称，因此不发送会话头",
      {
        endpointId,
        kind: typeof value,
      },
    ),
  );
  return undefined;
}

function defaultParamsOf(
  value: unknown,
  modelId: string,
  log: Log,
  t: Translator,
): Readonly<Record<string, unknown>> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    log.warn(
      t(
        "无法使用模型「{modelId}」的「defaultParams」：配置写入的不是对象，因此该模型的请求不带这些默认参数",
        {
          modelId,
        },
      ),
    );
    return {};
  }
  return value as Record<string, unknown>;
}
