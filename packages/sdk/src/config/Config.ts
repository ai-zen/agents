/**
 * 配置域：数据根上那份人可编辑的配置在内存里的一份活本。
 *
 * 启动读一次，之后只有显式 `reload()` 会把盘上的改动引进来。读盘是异步的，而问「这一段用哪个模型」
 * 的调用点都在同步路径上（建会话、唤醒），所以那一份必须在它们之前就已经落在内存里。
 * 这一笔只读：写与归一化属于还没搬进来的那一层，今天盘上是什么就是什么。
 *
 * 这里会出什么错：文档里 `models` 或 `endpoints` 写成了别的形状（一个对象、一个字符串），那一段
 * 会被当成空表 —— 之后每次建会话都报「没有可用模型」，读起来像用户少配了一条，而真正的原因是
 * 那一格写坏了。`reload()` 读不出来时向上抛，不把上一份悄悄擦了。
 */
import { asArray, asRecord, textOf } from "../shared/document.js";

/**
 * 配置文件那一份读写口：启动读一次，之后显式读与写。
 * 这里会出什么错：磁盘上的改动不会自己进来，要有人显式再读一次。
 */
export interface ConfigFile {
  read(): Promise<unknown>;
  write(document: unknown): Promise<void>;
}

/**
 * `models` 里的一条：这名模型叫什么、走哪个端点、出网时用哪个名字、收不收图。
 * 只收这里用得上的几格，`contextWindow`、`primary`、`defaultParams` 那些原样留在文件里不解析。
 */
export interface ConfigModel {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;
  readonly modelName: string;
  readonly family: string;
  readonly vision: boolean;
  readonly reasoningLevels: readonly string[];
}

/** `endpoints` 里的一条：地址与钥匙在这里，模型条目只认它的 id */
export interface ConfigEndpoint {
  readonly id: string;
  readonly name: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly description: string;
}

/** 一条模型条目连同它指向的那个端点：两者都在才算这一条可用 */
export interface ConfigModelWithEndpoint {
  readonly model: ConfigModel;
  readonly endpoint: ConfigEndpoint;
}

/**
 * 工具输出上限的出厂值（字符数）。
 *
 * 它是全局一项，不是工具参数、也不按助手分别设：模型在哪个会话里都一样，而按助手放开这一格
 * 只会让同一台宿主上的几段会话对「多少算多」各有一套说法。
 */
const DEFAULT_MAX_TOOL_OUTPUT = 32_768;

export class Config {
  private models = new Map<string, ConfigModel>();
  private endpoints = new Map<string, ConfigEndpoint>();
  private defaultModelId: string | null = null;
  private languageName = "";
  private maxToolOutputValue = DEFAULT_MAX_TOOL_OUTPUT;
  private blank = true;

  constructor(private readonly file: ConfigFile) {}

  /**
   * 把盘上那一份读进来，整份替换上一次的：解析途中失败时上一份原样留着，不会只换掉一半。
   * 读不出来就向上抛 —— 一台拿着空配置起得来的宿主，会把「文件写坏了」表现成「用户没配模型」。
   */
  async reload(): Promise<void> {
    const document = asRecord(await this.file.read());

    const models = new Map<string, ConfigModel>();
    for (const item of asArray(document.models)) {
      const model = readModel(item);
      if (model !== undefined) models.set(model.id, model);
    }

    const endpoints = new Map<string, ConfigEndpoint>();
    for (const item of asArray(document.endpoints)) {
      const endpoint = readEndpoint(item);
      if (endpoint !== undefined) endpoints.set(endpoint.id, endpoint);
    }

    this.models = models;
    this.endpoints = endpoints;
    this.defaultModelId = textOf(document.defaultModel) ?? null;
    this.languageName = textOf(document.language) ?? "";
    this.maxToolOutputValue = positiveOf(document.maxToolOutput) ?? DEFAULT_MAX_TOOL_OUTPUT;
    this.blank = Object.keys(document).length === 0;
  }

  /**
   * 盘上那份文档一个键都没有：这台宿主没有配置可读。
   * 两种情形在这里分不开，也不需要分开：文件不在，与文件是空对象。
   */
  get empty(): boolean {
    return this.blank;
  }

  /** 会话没有覆盖、定义也没有绑定时用它的那一台；没配就是 null */
  get defaultModel(): string | null {
    return this.defaultModelId;
  }

  /** 当前语言的标签；没配时是空串，取文案的那一处按缺省语言回落 */
  get language(): string {
    return this.languageName;
  }

  /**
   * 一次工具调用交回给模型的正文上限（字符数）；没配就是出厂值。
   * 写坏了（负数、零、不是数）也按出厂值走：上限为零会让每一把工具都只剩一句警告。
   */
  get maxToolOutput(): number {
    return this.maxToolOutputValue;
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
function readModel(value: unknown): ConfigModel | undefined {
  const raw = asRecord(value);
  const id = textOf(raw.id);
  if (id === undefined) return undefined;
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
  };
}

/** 一格正数；不是正数就是没给 */
function positiveOf(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

/** 一个端点条目；`apiKey` 允许是空串（本机端点常常不要钥匙），`baseUrl` 不行 */
function readEndpoint(value: unknown): ConfigEndpoint | undefined {
  const raw = asRecord(value);
  const id = textOf(raw.id);
  if (id === undefined) return undefined;
  return {
    id,
    name: textOf(raw.name) ?? id,
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
    baseUrl: textOf(raw.baseUrl) ?? "",
    description: textOf(raw.description) ?? "",
  };
}
