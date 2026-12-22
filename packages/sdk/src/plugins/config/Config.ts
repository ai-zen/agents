import { asArray, asRecord, reportUnknownKeys, textOf } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import type { FactoryConfigDocument } from "../../app/seed.js";
import { mergedEndpoints, mergedImageModels, mergedModels } from "../models/catalog.js";
import type { Store } from "../../store/Store.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

export interface ConfigImageModel {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;

  readonly modelName: string;

  readonly defaultSize?: string;

  readonly defaultQuality?: string;
}

export interface ConfigModel {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;
  readonly modelName: string;

  readonly family: string;
  readonly vision: boolean;
  readonly reasoningLevels: readonly string[];

  readonly contextWindow?: number;

  readonly maxOutputTokens?: number;

  readonly reasoningVisibility?: "text" | "summary" | "encrypted";

  readonly defaultParams: Readonly<Record<string, unknown>>;
}

export interface ConfigEndpoint {
  readonly id: string;
  readonly name: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly description: string;

  readonly capabilities: EndpointCapabilities;

  readonly headers: Readonly<Record<string, string>>;

  readonly providerSessionHeader?: string;
}

export interface EndpointCapabilities {
  readonly filesApi: boolean;
}

export interface ConfigModelWithEndpoint {
  readonly model: ConfigModel;
  readonly endpoint: ConfigEndpoint;
}

export class Config {
  private models = new Map<string, ConfigModel>();
  private endpoints = new Map<string, ConfigEndpoint>();
  private imageModelsValue: readonly ConfigImageModel[] = [];

  private unknownSaid: ReadonlySet<string> = new Set();

  constructor(
    private readonly seed: FactoryConfigDocument,

    private readonly log: Log,

    private readonly storeOf: () => Store,

    private readonly t: Translator = passThrough,
  ) {}

  async reload(): Promise<void> {
    const store = this.storeOf();
    const modelRows = mergedModels(store, this.seed);
    const endpointRows = mergedEndpoints(store, this.seed);
    const imageModelRows = mergedImageModels(store, this.seed);

    const models = new Map<string, ConfigModel>();
    for (const item of modelRows) {
      const model = readModel(item, this.log, this.t);
      if (model !== undefined) models.set(model.id, model);
    }

    const endpoints = new Map<string, ConfigEndpoint>();
    for (const item of endpointRows) {
      const endpoint = readEndpoint(item, this.log, this.t);
      if (endpoint !== undefined) endpoints.set(endpoint.id, endpoint);
    }

    this.models = models;
    this.endpoints = endpoints;
    this.imageModelsValue = imageModelRows
      .map((item) => readImageModel(item))
      .filter((model): model is ConfigImageModel => model !== undefined);

    this.reportUnknown(endpointRows, modelRows, imageModelRows);
  }

  private reportUnknown(
    endpointRows: readonly Readonly<Record<string, unknown>>[],
    modelRows: readonly Readonly<Record<string, unknown>>[],
    imageModelRows: readonly Readonly<Record<string, unknown>>[],
  ): void {
    const said = new Set<string>();
    this.reportUnknownOf("endpoints", endpointRows, ENDPOINT_FIELDS, said);
    this.reportUnknownOf("models", modelRows, MODEL_FIELDS, said);
    this.reportUnknownOf("imageModels", imageModelRows, IMAGE_MODEL_FIELDS, said);
    this.unknownSaid = said;
  }

  private reportUnknownOf(
    group: ConfigGroup,
    rows: readonly Readonly<Record<string, unknown>>[],
    known: readonly string[],
    said: Set<string>,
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
      this.unknownSaid,
      (item) => item.cell,
      (item) => {
        this.log.warn(
          this.t("无法读取「{id}」的 {cell}：是未知字段，已忽略", {
            id: item.id,
            cell: `${group}[${item.at}].${item.key}`,
          }),
        );
      },
    );
    for (const cell of current) said.add(cell);
  }

  get imageModels(): readonly ConfigImageModel[] {
    return this.imageModelsValue;
  }

  endpoint(id: string): ConfigEndpoint | undefined {
    return this.endpoints.get(id);
  }

  model(id: string): ConfigModelWithEndpoint | undefined {
    const model = this.models.get(id);
    if (model === undefined) return undefined;
    const endpoint = this.endpoints.get(model.endpointId);
    if (endpoint === undefined || endpoint.baseUrl === "") return undefined;
    return { model, endpoint };
  }
}

function readModel(value: unknown, log: Log, t: Translator): ConfigModel | undefined {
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

function readImageModel(value: unknown): ConfigImageModel | undefined {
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

const REASONING_VISIBILITIES = ["text", "summary", "encrypted"] as const;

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

type ConfigGroup = "endpoints" | "models" | "imageModels";

const ENDPOINT_FIELDS = [
  "id",
  "name",
  "apiKey",
  "baseUrl",
  "description",
  "capabilities",
  "headers",
  "providerSessionHeader",
] as const;

const MODEL_FIELDS = [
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

const IMAGE_MODEL_FIELDS = [
  "id",
  "name",
  "endpointId",
  "modelName",
  "defaultSize",
  "defaultQuality",
  "custom",
] as const;

function readEndpoint(value: unknown, log: Log, t: Translator): ConfigEndpoint | undefined {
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

export function endpointOf(
  config: Config,
  endpointId: string | undefined,
): ConfigEndpoint | undefined {
  return endpointId === undefined ? undefined : config.endpoint(endpointId);
}
