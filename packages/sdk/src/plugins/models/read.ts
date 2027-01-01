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
        t('Cannot read {cell} of "{id}": unknown field, ignored', {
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
      'Cannot use "reasoning_visibility" of model "{model_id}": it takes {allowed} only, so the model\'s declaration carries no visibility (wrote {wrote})',
      {
        model_id,
        allowed: REASONING_VISIBILITIES.join(t(", ")),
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
        'Cannot use "headers" of endpoint "{endpoint_id}": the configuration writes something that is not an object, so that endpoint\'s requests go without those headers',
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
        t(
          'Cannot use header "{key}" of endpoint "{endpoint_id}": its value is not a string, so that header is not sent',
          {
            endpoint_id,
            key,
          },
        ),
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
      'Cannot use "provider_session_header" of endpoint "{endpoint_id}": the configuration writes a {kind} instead of a header name, so no session header is sent',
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
        'Cannot use "default_params" of model "{model_id}": the configuration writes something that is not an object, so that model\'s requests go without those defaults',
        {
          model_id,
        },
      ),
    );
    return {};
  }
  return value as Record<string, unknown>;
}
