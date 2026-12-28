import { asArray, asRecord, reportUnknownKeys, textOf } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import type { EndpointRow, ImageModelRow, TextModelRow } from "./records.js";

export type CatalogGroup = "endpoints" | "text_models" | "image_models";

export const CATALOG_GROUPS: readonly CatalogGroup[] = ["endpoints", "text_models", "image_models"];

export const ENDPOINT_FIELDS = [
  "id",
  "name",
  "api_key",
  "base_url",
  "description",
  "capabilities",
  "headers",
  "provider_session_header",
] as const;

export const TEXT_MODEL_FIELDS = [
  "id",
  "name",
  "endpoint_id",
  "model_name",
  "family",
  "vision",
  "reasoning_levels",
  "default_params",
  "context_window",
  "max_output_tokens",
  "reasoning_visibility",
  "primary",
  "description",
] as const;

export const IMAGE_MODEL_FIELDS = [
  "id",
  "name",
  "endpoint_id",
  "model_name",
  "default_size",
  "default_quality",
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
  const context_window = positiveOf(raw.context_window);
  const max_output_tokens = positiveOf(raw.max_output_tokens);
  const reasoning_visibility = visibilityOf(raw.reasoning_visibility, id, log, t);
  return {
    id,
    name: textOf(raw.name) ?? id,
    endpoint_id: textOf(raw.endpoint_id) ?? "",
    model_name: textOf(raw.model_name) ?? id,
    family: textOf(raw.family) ?? "",
    vision: raw.vision === true,
    reasoning_levels: asArray(raw.reasoning_levels).filter(
      (level): level is string => typeof level === "string",
    ),
    ...(context_window === undefined ? {} : { context_window }),
    ...(max_output_tokens === undefined ? {} : { max_output_tokens }),
    ...(reasoning_visibility === undefined ? {} : { reasoning_visibility }),
    default_params: defaultParamsOf(raw.default_params, id, log, t),
  };
}

export function readImageModel(value: unknown): ImageModelRow | undefined {
  const raw = asRecord(value);
  const id = textOf(raw.id);
  if (id === undefined) return undefined;
  const default_size = textOf(raw.default_size);
  const default_quality = textOf(raw.default_quality);
  return {
    id,
    name: textOf(raw.name) ?? id,
    endpoint_id: textOf(raw.endpoint_id) ?? "",
    model_name: textOf(raw.model_name) ?? id,
    ...(default_size === undefined ? {} : { default_size }),
    ...(default_quality === undefined ? {} : { default_quality }),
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
  const provider_session_header = endpointSessionHeaderOf(raw.provider_session_header, id, log, t);
  return {
    id,
    name: textOf(raw.name) ?? id,
    api_key: typeof raw.api_key === "string" ? raw.api_key : "",
    base_url: textOf(raw.base_url) ?? "",
    description: textOf(raw.description) ?? "",
    capabilities: { files_api: asRecord(raw.capabilities).files_api === true },
    headers: endpointHeadersOf(raw.headers, id, log, t),
    ...(provider_session_header === undefined ? {} : { provider_session_header }),
  };
}

export function reportUnknownCatalogFields(
  rows: {
    readonly endpoints: readonly Readonly<Record<string, unknown>>[];
    readonly text_models: readonly Readonly<Record<string, unknown>>[];
    readonly image_models: readonly Readonly<Record<string, unknown>>[];
  },
  previous: ReadonlySet<string>,
  log: Log,
  t: Translator = passThrough,
): ReadonlySet<string> {
  const said = new Set<string>();
  reportUnknownOf("endpoints", rows.endpoints, ENDPOINT_FIELDS, previous, said, log, t);
  reportUnknownOf("text_models", rows.text_models, TEXT_MODEL_FIELDS, previous, said, log, t);
  reportUnknownOf("image_models", rows.image_models, IMAGE_MODEL_FIELDS, previous, said, log, t);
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
  model_id: string,
  log: Log,
  t: Translator,
): "text" | "summary" | "encrypted" | undefined {
  if (value === undefined || value === null) return undefined;
  if (isOneOf(value, REASONING_VISIBILITIES)) return value;
  log.warn(
    t(
      "无法使用模型「{model_id}」的「reasoning_visibility」：该字段只取 {allowed} 之一，因此该模型不声明推理可见性（写入的是 {wrote}）",
      {
        model_id,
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
  endpoint_id: string,
  log: Log,
  t: Translator,
): Readonly<Record<string, string>> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    log.warn(
      t(
        "无法使用端点「{endpoint_id}」的「headers」：配置写入的不是对象，因此该端点的请求不带这些请求头",
        {
          endpoint_id,
        },
      ),
    );
    return {};
  }
  const headers: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry !== "string") {
      log.warn(
        t("无法使用端点「{endpoint_id}」的请求头「{key}」：该值不是字符串，因此不发送该请求头", {
          endpoint_id,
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
  endpoint_id: string,
  log: Log,
  t: Translator,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value === "" ? undefined : value;
  log.warn(
    t(
      "无法使用端点「{endpoint_id}」的「provider_session_header」：配置写入的是 {kind}，不是请求头名称，因此不发送会话头",
      {
        endpoint_id,
        kind: typeof value,
      },
    ),
  );
  return undefined;
}

function defaultParamsOf(
  value: unknown,
  model_id: string,
  log: Log,
  t: Translator,
): Readonly<Record<string, unknown>> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    log.warn(
      t(
        "无法使用模型「{model_id}」的「default_params」：配置写入的不是对象，因此该模型的请求不带这些默认参数",
        {
          model_id,
        },
      ),
    );
    return {};
  }
  return value as Record<string, unknown>;
}
