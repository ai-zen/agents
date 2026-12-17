/**
 * 配置域：运行期读的那三份实体清单（端点 / 文本模型 / 图片模型）在内存里的一份活本。
 *
 * 启动读一次，之后只有显式 `reload()` 会把库里的改动引进来。读是异步的，而问「这一段用哪个模型」
 * 的调用点都在同步路径上（建会话、唤醒），所以那一份必须在它们之前就已经落在内存里。
 *
 * 这一份**不读盘上任何文件**（2026-12-16 裁定）：三份实体是「出厂那几条在代码里、用户自建的
 * 在库里」，两份合成一份（`models/catalog.ts` 的 `merged*`）；偏好那半边归 `app.settings`
 * （`TRD.md` §18），这一份一个偏好读口都没有，也不转手。盘上那份旧的 `config.json` 这一代
 * 不读、不迁、不动。
 *
 * 这里会出什么错：库里一行写坏了 id，那一行会被跳开 —— 之后每次建会话都报「没有可用模型」，
 * 读起来像用户少配了一条，而真正的原因是那一行没有 id。
 */
import { asArray, asRecord, textOf } from "../app/document.js";
import type { Log } from "../app/ports.js";
import type { FactoryConfigDocument } from "../app/seed.js";
import { mergedEndpoints, mergedImageModels, mergedModels } from "../models/catalog.js";
import type { Store } from "../store/Store.js";

/**
 * `imageModels` 里的一条：这条图片模型叫什么、走哪个端点、出网时用哪个名字、没给尺寸与质量时拿什么补。
 *
 * 形状照旧版 `ImageModelDefinition`（`reference/agents/packages/sdk/src/types/index.ts:191-211`）里运行期
 * 用得上的那几格。`description` / `custom` / `version` 不收：前一个不出网，后两个是写面与出厂目录的
 * 归属标记（`config/models.ts`、`models/catalog.ts` 自己读得到）。
 *
 * 与 `ConfigModel` 的差别只有一处：图片模型没有族、没有窗口、没有档位 —— 它只是一组填得出来的字段，
 * 所以这里收的就是那几格，没有声明要折。
 */
export interface ConfigImageModel {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;
  /**
   * 发给端点的图片模型名（旧版 `imageModels` 的 `modelName ?? id`，`GenerateImageTool.ts` 的那一句）。
   * 缺了就用 id：少了它请求体会带一个空串，端点那边报的是参数错而不是配置错。
   */
  readonly modelName: string;
  /** 调用方没给 `size` 时用这一格；两格都没给就不带这个键 */
  readonly defaultSize?: string;
  /** 同上，`quality` 那一格（出厂 `glm-image` 写的是 `hd`） */
  readonly defaultQuality?: string;
}

/**
 * `models` 里的一条：这名模型叫什么、走哪个端点、出网时用哪个名字、说哪种方言、收不收图、默认带什么参数。
 * 只收这里用得上的几格，`primary`、`description` 那些原样留在文件里不解析。
 */
export interface ConfigModel {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;
  readonly modelName: string;
  /**
   * 这个模型说哪种方言（旧版 `ModelDefinition.family`）：`models/registry.ts` 那张表的键。
   * 没写是空串，由 `resolveModel.at` 按本仓默认那一族（`chat-completions`）造模型。
   * 这里只原样带过文件名，不判认不认得：判据在装配那一处（族表也只有一张）。
   * 这里会出什么错：折进来而不消费，写了个族名的模型会被当成默认那一族发出去 —— OpenAI 那三条
   * Responses 的模型就是这样打到 `/chat/completions` 上的。
   */
  readonly family: string;
  readonly vision: boolean;
  readonly reasoningLevels: readonly string[];
  /**
   * 真实上下文窗口（模型方声明的物理上限，token）；不是产品那两条用量线。
   *
   * 出网不带它，只进 `ModelDeclaration.contextWindow`（`models/resolveModel.ts` 的 `declarationOf`，
   * 旧版 `models/declaration.ts:18-22`）。写成非正数当没写（与 `maxToolOutput` 那一格同一个读法）。
   */
  readonly contextWindow?: number;
  /** 单次响应最多能出多少 token（模型方声明）；同上，只进声明那一格 */
  readonly maxOutputTokens?: number;
  /**
   * 思考以什么形式回到客户端：明文 / 摘要 / 只有凭证。只进声明那一格
   * （旧版 `models/declaration.ts:31-34`）；写坏了当没写，记一行（`visibilityOf`）。
   */
  readonly reasoningVisibility?: "text" | "summary" | "encrypted";
  /**
   * 这一行的默认参数，原样留一份（整块自由 JSON，读进来是什么就是什么）。
   *
   * 不在这里收窄成内核那份封闭语义（`ChatParams`）：认哪几格、写错类型怎么办是出网那一侧的判据
   * （`models/resolveModel.ts` 的 `defaultsOf`），配置域只负责把文件里那一块原样带过来。
   * 旧版同一格由 `createModel` 的 `mergeParams` 合进这一次请求
   * （`reference/agents/packages/sdk/src/runtime/createModel.ts:42`、`:84`）；出厂给 glm 那三条写的是
   * `{ reasoningLevel: "max" }`（出厂清单里那三条模型各自的 `defaultParams`）。
   * 这里会出什么错：这一格没有读者时，出厂写着档位、请求体里不带档位 —— 同一个模型答出来的东西
   * 与旧版不同，而界面上看不出任何差别。
   */
  readonly defaultParams: Readonly<Record<string, unknown>>;
}

/**
 * `endpoints` 里的一条：地址与钥匙在这里，模型条目只认它的 id。
 *
 * `capabilities` 是端点的能力声明（今天是唯一一格 `filesApi`）：产出侧在**产生 assetId 的那一刻**
 * 要问一句「这一份字节传给这台端点、还是出网时内联 base64」，问的就是它（`Assets.put`）。它随这一行
 * 住在库里（`Store` 的 `endpoints` 那一组），出厂清单里该家端点写了 `true`（今天只有 deepseek）。
 * **缺省是 `false`**：格子里没写就是「这台端点不认 Files API」，不是「先猜它认、不成再退」——
 * 猜错的那一趟会把一份字节上传到一个不存在的 `/files` 上。多写的键不报错也不生效，认不出的一格
 * 记一行（`reportUnknown`）。
 */
export interface ConfigEndpoint {
  readonly id: string;
  readonly name: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly description: string;
  /** 端点能力：认不认 Files API（`POST {baseUrl}/files` 换 `file_id`，之后每条请求只带那个 id） */
  readonly capabilities: EndpointCapabilities;
  /**
   * 用户自己写在端点上的那几格请求头（字符串字典）。
   *
   * 与 `providerSessionHeader` 的关系：这里写了同名的键以这里为准 —— 用户显式设的值压过自动填的
   * 那一条（拼头的次序在 `models/ChatCompletionsModel.ts` 的 `wireHeaders`，与旧版
   * `createModel.ts:135-145` 的 `headersOf` 同一份：`...endpoint.headers` 摆在最后一行）。
   * 写坏了（不是对象，或者某一格的值不是字符串）当没有：那几格一条都不带，读的时候记一行
   * （`endpointHeadersOf`）。
   * 这里会出什么错：这一格没有读者时，用户在手写端点上配的头一个字节也发不出去，而配置里写得
   * 好好的 —— 服务方那边回的是「缺某个头」，本仓看不出是配置没生效。
   */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * 把这一段上下文的标识放进哪个请求头；没写就是不带（一个字节都不多带）。
   *
   * 出厂 `opencode-go` 写了 `x-opencode-session`：不带那个头，这家服务方直接回
   * `400 MissingSessionID`（那个端点在出厂清单里的 `providerSessionHeader` 那一格）。值是 `resolveModel` 交给模型的那一串
   * （一段会话一串，跨重启不变），拼头的判据照旧版 `createModel.ts:160-167` 的
   * `providerSessionHeaderOf`。
   */
  readonly providerSessionHeader?: string;
}

/**
 * 端点的能力声明：今天是唯一一格 —— 这家端点认不认 Files API。
 *
 * 这一格是「上传还是内联」的**唯一判据**（`Assets.put` 只读它）。它不由代码按端点 id 猜：同一家
 * 服务方的不同部署、代理后面那一层都可能不认 `/files`，所以由那一行说了算，缺省 `false`。
 */
export interface EndpointCapabilities {
  readonly filesApi: boolean;
}

/** 一条模型条目连同它指向的那个端点：两者都在才算这一条可用 */
export interface ConfigModelWithEndpoint {
  readonly model: ConfigModel;
  readonly endpoint: ConfigEndpoint;
}

export class Config {
  private models = new Map<string, ConfigModel>();
  private endpoints = new Map<string, ConfigEndpoint>();
  private imageModelsValue: readonly ConfigImageModel[] = [];
  /**
   * 上一趟点过名的那些未知格（`models/<id>/<格>` 这样的键，见 {@link reportUnknown}）：同一格不重复说。
   */
  private unknownSaid: ReadonlySet<string> = new Set();

  /**
   * `seed` 是装配方交进来的那一份出厂 `config.json`（`AppDeps.seed.config`）：三份实体的清单由它
   * 与库里那几条合成（`models/catalog.ts` 的 `merged*`），偏好那十格的默认也在登记那一处从它取
   * （`settings/core.ts`）。来自**注入的那一份**，不是一个常量。
   */
  constructor(
    private readonly seed: FactoryConfigDocument,
    /**
     * 日志那一格：配置读进来的那几行「写了却没效果」写在这里。
     * 由构造方交（`App` 交的是根上那一份），不在这一层另取一处 —— 写到哪儿是根的决定。
     */
    private readonly log: Log,
    /**
     * 库里那三组实体（`TRD.md` §18.6）：端点 / 文本模型 / 图片模型的**清单**读的是它，与出厂的清单
     * 合并（`models/catalog.ts` 的 `merged*`）。运行期问「这一段用哪台端点、哪条模型」走的就是这一份
     * （`model()` / `endpoint()` / `imageModels`）。
     */
    private readonly store: Store,
  ) {}

  /**
   * 把库里那三组重读一遍，整份替换上一次的：出厂那几条在代码里、用户自建（与改过）的在库里，
   * 两份合并（`TRD.md` §18.6）。
   *
   * 盘上被手改的东西不自己进来：要到下一次启动或下一次显式 `reload()`。
   */
  async reload(): Promise<void> {
    const modelRows = mergedModels(this.store, this.seed);
    const endpointRows = mergedEndpoints(this.store, this.seed);
    const imageModelRows = mergedImageModels(this.store, this.seed);

    const models = new Map<string, ConfigModel>();
    for (const item of modelRows) {
      const model = readModel(item, this.log);
      if (model !== undefined) models.set(model.id, model);
    }

    const endpoints = new Map<string, ConfigEndpoint>();
    for (const item of endpointRows) {
      const endpoint = readEndpoint(item, this.log);
      if (endpoint !== undefined) endpoints.set(endpoint.id, endpoint);
    }

    this.models = models;
    this.endpoints = endpoints;
    this.imageModelsValue = imageModelRows
      .map((item) => readImageModel(item, this.log))
      .filter((model): model is ConfigImageModel => model !== undefined);

    // 三组条目里谁也不认的那几格：这一趟读进来的这一份点名一次
    this.reportUnknown(endpointRows, modelRows, imageModelRows);
  }

  /**
   * 三组实体里谁也不认的那几格：不删、不改用，但点名一句（`TRD.md` §4.3 末句那一口径；设置的未知键
   * 同一条，`settings/Settings.ts` 的 `reportUnknown`）。句子说是哪一组第几条、哪一个 id 的哪一格 ——
   * 只写「有一个未知格」的话，用户在一条长清单上找不到它。
   *
   * 同一个格只说一次：`reload()` 挂在每一台启动与每一次 `workspace.reload` 上，同一格每趟说一句就
   * 等于没有（§18.3「一句刷满屏」）。那一格从清单里没了就把它忘掉，之后再加回来会再说一次。
   *
   * 这里会出什么错：把一张「认得的格」清单写得太窄（运行期不解析、可清单里本来就有的那几格，例如
   * `primary` 与 `description`）—— 那样出厂那几十条模型会在每一次启动时各报一句，真写错的那一格就
   * 淹在里头。
   */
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

  /** 一组实体的条目逐条过一遍（`said` 收这一趟见到的格，下一趟据此不重复说） */
  private reportUnknownOf(
    group: ConfigGroup,
    rows: readonly Readonly<Record<string, unknown>>[],
    known: readonly string[],
    said: Set<string>,
  ): void {
    for (const [at, raw] of rows.entries()) {
      const id = textOf(raw.id);
      // 没有 id 的那一行整条不用（`readModel` 那三个读法同一判据），它那几格也就没有名字可点
      if (id === undefined) continue;
      for (const key of Object.keys(raw)) {
        if (known.includes(key)) continue;
        const cell = `${group}/${id}/${key}`;
        said.add(cell);
        if (this.unknownSaid.has(cell)) continue;
        this.log.warn(`Cannot read ${group}[${at}].${key} of "${id}": unknown field, ignored`);
      }
    }
  }

  /**
   * `imageModels` 这一格：图片模型那几条，按合并之后的次序。
   *
   * 运行期只有一个读者：`builtin/GenerateImageTool.ts`。它要的是「配了哪几条、缺省尺寸与质量是什么」，
   * 以及「点名的 id 不在时把现有这几条报出去」。
   * 于是「没有图片模型」这件事在出网的那一刻由工具自己说出来，而不是炸掉整台宿主。
   */
  get imageModels(): readonly ConfigImageModel[] {
    return this.imageModelsValue;
  }
  /**
   * 按 id 取一个端点。
   *
   * 文本模型那一侧不用它（`model()` 把模型与端点一起交回，解析只能经过那里）；图片模型没有解析这一
   * 层，工具手上只有 `endpointId` 这一格，所以这里单独交出端点本身。不判 `baseUrl` 空不空：出网那一
   * 刻打到一个空地址上去，工具那句错会带上端点名与型号，比这里悄悄给 `undefined` 说得清。
   */
  endpoint(id: string): ConfigEndpoint | undefined {
    return this.endpoints.get(id);
  }
  /**
   * 按 id 取一条模型，连同它指向的端点。`undefined` 有三种来路，对调用方是同一件事：这个 id 用不了。
   * 三种：没有这个 id、它指向的端点没有登记、那个端点没有地址。
   * 这里会出什么错：只判 `models` 里有没有那一格就把模型造出来，请求会打到一个空地址上，
   * 失败句子说的是「连不上」，与真正的原因（端点没配）隔了一层。
   */
  model(id: string): ConfigModelWithEndpoint | undefined {
    const model = this.models.get(id);
    if (model === undefined) return undefined;
    const endpoint = this.endpoints.get(model.endpointId);
    if (endpoint === undefined || endpoint.baseUrl === "") return undefined;
    return { model, endpoint };
  }
}

/**
 * 一条模型条目：`id` 是配置里的键，`modelName` 是出网时写在请求体里的那个名字（缺了就用 id，
 * 少了它请求体会带一个空串，端点那边报的是参数错而不是配置错）。
 */
function readModel(value: unknown, log: Log): ConfigModel | undefined {
  const raw = asRecord(value);
  const id = textOf(raw.id);
  if (id === undefined) return undefined;
  const contextWindow = positiveOf(raw.contextWindow);
  const maxOutputTokens = positiveOf(raw.maxOutputTokens);
  const reasoningVisibility = visibilityOf(raw.reasoningVisibility, id, log);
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
    defaultParams: defaultParamsOf(raw.defaultParams, id, log),
  };
}

/**
 * 一条图片模型：`id` 是配置里的键，`modelName` 是请求体里那个 `model`（缺了就用 id，与 `readModel`
 * 同一个读法）。缺省尺寸与质量只认非空字符串，写坏了当没给 —— 出网时就不带那个键，由端点自己定，
 * 比把一个 `null` 或 `""` 发出去要好（后者在有些端点上是 400）。
 * 没有 `id` 的那一行整条丢掉：图片模型是按 id 点名的（`defaultImageModel` 与工具的 `model` 参数都指它），
 * 没 id 的一行谁也点不到。
 */
function readImageModel(value: unknown, log: Log): ConfigImageModel | undefined {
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

/**
 * 思考的可见形式：只有那三个值，其余（拼错、写成了别的词）当没写并记一行。
 * 这一格只进 `ModelDeclaration.reasoningVisibility`，出网不带它，所以写坏了一个字节都不影响请求 ——
 * 但声明里少了一格会让「思考以什么形式回来」的读数凭空少一个已知值，所以那一行还是要写。
 */
const REASONING_VISIBILITIES = ["text", "summary", "encrypted"] as const;

function visibilityOf(
  value: unknown,
  modelId: string,
  log: Log,
): "text" | "summary" | "encrypted" | undefined {
  if (value === undefined || value === null) return undefined;
  if (isOneOf(value, REASONING_VISIBILITIES)) return value;
  log.warn(
    `Cannot use "reasoningVisibility" of model "${modelId}": it takes ${REASONING_VISIBILITIES.join(", ")}, so the model's declaration carries no visibility (wrote ${JSON.stringify(value)})`,
  );
  return undefined;
}

/** 一格取值在不在那几条里 */
function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

/** 一格正数；不是正数就是没给 */
function positiveOf(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

/** 三组实体的名字：`Store` 上那三格，也是未知格那一句里的前半句 */
type ConfigGroup = "endpoints" | "models" | "imageModels";

/** 端点那一行认得的那几格：`readEndpoint` 全部读它们；多出来的键是未知格，丢掉并记一行 */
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

/**
 * `models` 那一行认得的那几格：`readModel` 读的那几格，加上清单里本来就写着、运行期不解析的两格
 *（`primary` 是「这一台端点的首要模型」，`config/endpoints.ts` 按它落 `defaultModel`；`description`
 * 是那一行的说明，出网不带它）。那两格不算未知格：认不认得看的是「这一份数据形状里有没有它」。
 */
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

/** 同上，图片模型那一行（`custom` 是「这一行归谁」，`config/models.ts` 的删与改按它判） */
const IMAGE_MODEL_FIELDS = [
  "id",
  "name",
  "endpointId",
  "modelName",
  "defaultSize",
  "defaultQuality",
  "custom",
] as const;

/** 一个端点条目；`apiKey` 允许是空串（本机端点常常不要钥匙），`baseUrl` 不行 */
function readEndpoint(value: unknown, log: Log): ConfigEndpoint | undefined {
  const raw = asRecord(value);
  const id = textOf(raw.id);
  if (id === undefined) return undefined;
  const providerSessionHeader = endpointSessionHeaderOf(raw.providerSessionHeader, id, log);
  return {
    id,
    name: textOf(raw.name) ?? id,
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
    baseUrl: textOf(raw.baseUrl) ?? "",
    description: textOf(raw.description) ?? "",
    // 缺格与写坏都是 `false`：那一格是「这台端点认 Files API」的肯定话，没有说就是没有
    capabilities: { filesApi: asRecord(raw.capabilities).filesApi === true },
    headers: endpointHeadersOf(raw.headers, id, log),
    ...(providerSessionHeader === undefined ? {} : { providerSessionHeader }),
  };
}

/**
 * 端点上手写的那几格头：只认字符串值。
 *
 * 整格写坏了（不是对象）与某一格写坏了（值不是字符串）处置一样：那一格不带，记一行。不抛 ——
 * 一份写坏的 `headers` 不该让整台宿主起不来，少带一个头远好于没有模型可用。记那一行是因为
 * 「配了却没效果」这件事在界面上看不出来。
 */
function endpointHeadersOf(
  value: unknown,
  endpointId: string,
  log: Log,
): Readonly<Record<string, string>> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    log.warn(
      `Cannot use "headers" of endpoint "${endpointId}": the configuration writes something that is not an object, so this endpoint's requests go without those headers`,
    );
    return {};
  }
  const headers: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry !== "string") {
      log.warn(
        `Cannot use header "${key}" of endpoint "${endpointId}": its value is not a string, so that header is not sent`,
      );
      continue;
    }
    headers[key] = entry;
  }
  return headers;
}

/**
 * 端点上那一格「会话标识放哪个头」：非空字符串才算写了。
 *
 * 写成别的东西当没有并记一行：这一格决定要不要带一个头，值本身留在 `resolveModel` 那一侧按会话
 * 现取 —— 写坏的时候宁可一个字节都不多带，也不要拿 `"true"`/`"x-opencode-session"` 这种半截
 * 名字去当请求头的键（fetch 会当场抛，而错误句子与配置毫无关系）。
 */
function endpointSessionHeaderOf(value: unknown, endpointId: string, log: Log): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value === "" ? undefined : value;
  log.warn(
    `Cannot use "providerSessionHeader" of endpoint "${endpointId}": the configuration writes a ${typeof value} instead of a header name, so no session header is sent`,
  );
  return undefined;
}

/**
 * 模型那一行的默认参数：整块原样带过来，不收窄、不判类型（判据在 `resolveModel.ts` 的 `defaultsOf`）。
 *
 * 整格写成别的东西（数组、字符串、数字）当没有并记一行：出网那一侧看到的是 `{}`，与「没写」同一条
 * 路。留着那一行日志，是因为「`defaultParams` 写了却没生效」在界面上同样看不出来。
 */
function defaultParamsOf(
  value: unknown,
  modelId: string,
  log: Log,
): Readonly<Record<string, unknown>> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    log.warn(
      `Cannot use "defaultParams" of model "${modelId}": the configuration writes something that is not an object, so this model's requests go without those defaults`,
    );
    return {};
  }
  return value as Record<string, unknown>;
}

/**
 * 「当前端点」的判据，**只有这一处**：一格 `endpointId`（模型的 `agent.model.endpointId`、图片模型
 * 那一行上的 `endpointId`、或者按会话模型解析出来的那一格）→ 配置里那一台端点本身（含
 * `capabilities.filesApi`，产出侧上传与否只看它）。
 *
 * `endpointId` 空着不是「挑一台」：`undefined` 就是**此刻不知道端点** —— 素材照样落域，只是不传、
 * 不记，出网内联 base64（`Assets.put` 那个判据）。同样地，id 指着配置里没有的那一台也是 `undefined`，
 * 不回落、不猜。猜错的那一趟会把一份字节传到一个不相干的 `/files` 上。
 */
export function endpointOf(
  config: Config,
  endpointId: string | undefined,
): ConfigEndpoint | undefined {
  return endpointId === undefined ? undefined : config.endpoint(endpointId);
}
