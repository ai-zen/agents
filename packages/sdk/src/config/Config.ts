/**
 * 配置域：数据根上那份人可编辑的配置在内存里的一份活本。
 *
 * 启动读一次，之后只有显式 `reload()` 会把盘上的改动引进来。读盘是异步的，而问「这一段用哪个模型」
 * 的调用点都在同步路径上（建会话、唤醒），所以那一份必须在它们之前就已经落在内存里。
 * 这一笔只读：播种、坏文件恢复与出厂托管同步在它之前跑（`config/bootstrap.ts`，`App.start()` 的
 * 第一件事），所以到这里盘上那份已经是「该有的都在」的那一份，读成什么就是什么。
 *
 * 除了几格给运行期现读的值（`model()` / `defaultModel` / `imageModels` / `defaultImageModel` /
 * `namingModel` / `language` / `maxToolOutput` / `autoTitle`），整份文档也留在这里（`document`）：
 * 配置面的读面（`config.get`）要的是「盘上那一份，
 * 一格不少」，而从内存这份贴出来的形状没有第二处真相。写面只有一个入口 {@link patch} —— 归一化、
 * 与磁盘合并、落盘、重读四件事都在那里做完，过程一律不自己写文件（旧版 `GeneralConfig.write` 是
 * 同一处口径）。
 *
 * 模块自己的那几格与偏好那半边都不在这里了（`TRD.md` §18）：偏好（语言、自动起名、工具输出上限、中断策略
 * 两项、五个默认项）是 `settings` 那一域的事，值只有一个来路（`app.settings`，缺省写在登记那一处）；那几格
 * 的旧读口（`defaultModel` / `language` / `autoTitle` / `interruptStrategies` …）暂时还挂在这一份上，但
 * 它们只是转问 `settings` —— 一处值，不是两份状态，过渡在第二期收掉。这一份留下的是三份**实体**数据
 * （端点 / 文本模型 / 图片模型）与 `config.json` 那一份文档。
 *
 * `config.json` 里那几个旧位置（`language`、`autoTitle`…）这一期已经不读了，但它们仍算「认得的格」
 * （`CORE_CONFIG_FIELDS`）—— 第三期迁移之前它们是死字节：读取处会当它们是未知格而点名，而它们确实是
 * 那份文件的合法历史。
 *
 * 这里会出什么错：文档里 `models` 或 `endpoints` 写成了别的形状（一个对象、一个字符串），那一段
 * 会被当成空表 —— 之后每次建会话都报「没有可用模型」，读起来像用户少配了一条，而真正的原因是
 * 那一格写坏了。`reload()` 读不出来时向上抛，不把上一份悄悄擦了。
 */
import { asArray, asRecord, describe, textOf } from "../app/document.js";
import { GENERATION_FIELD, ownGenerationProblem, stamped } from "../app/generation.js";
import type { Log } from "../app/ports.js";
import type { FactoryConfigDocument } from "../app/seed.js";
import { HostError } from "../link/hostError.js";
import type { InterruptStrategies, Settings } from "../settings/Settings.js";
import { normalizeConfig } from "./normalize.js";

/**
 * 配置文件那一份读写口：启动读一次，之后显式读与写。
 * 这里会出什么错：磁盘上的改动不会自己进来，要有人显式再读一次。
 */
export interface ConfigFile {
  read(): Promise<unknown>;
  write(document: unknown): Promise<void>;
}

/**
 * `imageModels` 里的一条：这条图片模型叫什么、走哪个端点、出网时用哪个名字、没给尺寸与质量时拿什么补。
 *
 * 形状照旧版 `ImageModelDefinition`（`reference/agents/packages/sdk/src/types/index.ts:191-211`）里运行期
 * 用得上的那几格。`description` / `custom` / `version` 不收：前一个不出网，后两个是写面与出厂同步
 * 的归属标记（`config/models.ts`、`config/normalize.ts` 自己读得到）。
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
 * 要问一句「这一份字节传给这台端点、还是出网时内联 base64」，问的就是它（`Assets.put`）。它随配置
 * 文档走（`normalize.ts` 只补整体缺失、不覆盖），出厂清单里该家端点写了 `true`（今天只有 deepseek）。
 * **缺省是 `false`**：格子里没写就是「这台端点不认 Files API」，不是「先猜它认、不成再退」——
 * 猜错的那一趟会把一份字节上传到一个不存在的 `/files` 上。多写的键不报错也不生效，认不出的一格
 * 记一行（`readEndpoint`）。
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
 * 服务方的不同部署、代理后面那一层都可能不认 `/files`，所以由配置说了算，缺省 `false`。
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
   * 整份文档：`reload()` 读进来的那一份，`patch()` 写完之后重读回来的那一份。
   * 只在这里留一份 —— 配置面读的那一格（`read()`）与写的那一格（`patch()`）都指着它。
   */
  private document: Record<string, unknown> = {};
  /**
   * 上一趟 `reload()` 点名过的未知格：同一个键不重复说（`reload()` 在每一笔 `patch()` 尾上都会跑，
   * 一句「未知格」刷满屏就等于没有，`plugins/auto-refresh` 读档位那一格同一个口径）。
   * 存的是上一趟那几格，所以「改好了不会再报、后来又写回一个不认得的键」照样会再说一句。
   */
  private unknownWarned: ReadonlySet<string> = new Set();

  /**
   * `seed` 是装配方交进来的那一份出厂 `config.json`（`AppDeps.seed.config`）。
   *
   * 两个用处都是「向出厂对齐」：`normalizeConfig` 拿它补缺格（`patch()` 写盘那一路），
   * `interruptStrategies` 拿它当缺格时的回落。两处都来自**注入的那一份**，不是一个常量 ——
   * 换一套出厂清单的宿主，这两条跟着它换。
   */
  constructor(
    private readonly file: ConfigFile,
    private readonly seed: FactoryConfigDocument,
    /**
     * 日志那一格：配置读进来的那几行「写了却没效果」写在这里。
     * 由构造方交（`App` 交的是根上那一份），不在这一层另取一处 —— 写到哪儿是根的决定。
     */
    private readonly log: Log,
    /**
     * 那份文件在盘上叫哪个名字（`paths.configFile`）：那一句「不是这一代的」里要能读出它来。
     * **必给，不是可选** —— 可选就等于「有一处能不给」，那一处的句子就报不出文件路径（仓主
     * 2026-12-15 定的）。构造点只有 `App` 一处，代价就那一行。
     */
    private readonly at: string,
    /**
     * 设置那一域（`app.settings`）：偏好那几格的**唯一**来路。这一份保留的旧读口只是转问它（
     * `defaultModel` / `defaultAgent` / `language` / `autoTitle` / `maxToolOutput` / `interruptStrategies`）
     * —— 过渡，第二期把它们送上 `Settings` 自己那几格（`TRD.md` §18.1）。
     */
    private readonly settings: Settings,
  ) {}

  /**
   * 把盘上那一份读进来，整份替换上一次的：解析途中失败时上一份原样留着，不会只换掉一半。
   * 读不出来就向上抛 —— 一台拿着空配置起得来的宿主，会把「文件写坏了」表现成「用户没配模型」。
   *
   * 盘上那一份**不是这一代的**（`"version"` 缺着、或者不是 2）同样抛，而且句子说的是这件事：
   * 这一档不是「文件坏了」，不许按坏文件处置（改名留档再写回出厂）—— 那一份不是我们写的，
   * 换掉它等于替别人做了决定（`app/generation.ts`）。
   */
  async reload(): Promise<void> {
    const document = asRecord(await this.file.read());
    this.refuseForeign(document, false);

    const models = new Map<string, ConfigModel>();
    for (const item of asArray(document.models)) {
      const model = readModel(item, this.log);
      if (model !== undefined) models.set(model.id, model);
    }

    const endpoints = new Map<string, ConfigEndpoint>();
    for (const [at, item] of asArray(document.endpoints).entries()) {
      const endpoint = readEndpoint(item, at, this.log);
      if (endpoint !== undefined) endpoints.set(endpoint.id, endpoint);
    }

    this.models = models;
    this.endpoints = endpoints;
    this.document = document;
    this.imageModelsValue = asArray(document.imageModels)
      .map((item) => readImageModel(item, this.log))
      .filter((model): model is ConfigImageModel => model !== undefined);
    this.reportUnknownFields(document);
  }

  /**
   * 盘上那份配置里谁也不认的那几格（`TRD.md` §4.3 末句）：点名一句、丢在一边。
   *
   * 认得的只有核心自己那几格（{@link CORE_CONFIG_FIELDS}）：谁都不认的键读进来没有一处用得上，而用户手写
   * 错一个字母时界面上什么也不会说 —— 那一句是唯一的回声。
   * 盘上那份文档一个字节都不改（`read()` 交回的是写的人自己写的那一份，删掉一格就等于替人删了它），
   * 「丢」的意思是没有任何一处读它。
   *
   * 同一个键只说一次（理由见 `unknownWarned`）。
   */
  private reportUnknownFields(document: Record<string, unknown>): void {
    const known = new Set<string>(CORE_CONFIG_FIELDS);
    const unknown = Object.keys(document).filter((key) => !known.has(key));
    for (const key of unknown) {
      if (this.unknownWarned.has(key)) continue;
      this.log.warn(`Cannot read ${key} of "${this.at}": unknown field, ignored`);
    }
    this.unknownWarned = new Set(unknown);
  }

  /**
   * 整份配置文档：`config.json` 里那一份，一格不少（`contextWindow`、`primary` 这些运行期不解析的格
   * 也在里面 —— 写的人要看见自己写下的那一份，少一格就等于替人删了它）。
   *
   * 交回的是一份**副本**：调用方拿它拼补丁、摊给出参都行，改它不会改到内存这一份，更不会改到磁盘。
   * 旧版 `GeneralConfig.read()` 交的是活着的那个对象，写口只有一处时那样也安全；这一版多了几条
   * 过程，副本让「谁改了配置」只有一个答案。
   */
  read(): Record<string, unknown> {
    return copyOf(this.document);
  }

  /**
   * 改几格：**配置面的唯一写入口**。所有写配置的过程都走它，谁都不自己写文件。
   *
   * 四件事按序做完：
   *
   * 1. **与磁盘那一份合并**：先现读一次盘，补丁只盖它给出来的那几格。基不是内存那份 —— 手改过
   *    文件而宿主还没 `reload()` 时，拿内存当基会把别人刚写的那几格抹掉。
   * 2. **归一化**（`normalize.ts` 的 `normalizeConfig`）：缺格与非法值补成出厂值，写进文件的永远是
   *    合法形状。**托管同步不在这里**：`syncManagedConfig` 是启动那一步的事（旧版
   *    `ConfigManager.write` 之后也不重算，同一条口径），写一笔不重排出厂清单 —— 否则「删一条
   *    出厂端点」在这一次调用里就自己长回来了，用户会以为删失败而其实是被同步盖回去。
   * 3. **落盘**：走 `AppDeps.config` 那个写口（宿主那一侧是 `bootstrap.ts` 的临时文件 + `rename`，
   *    一份配置不留半成品）。
   * 4. **重读**：写完立刻 `reload()`。运行期读的正是内存这一份（`maxToolOutput` 被每一把工具现读、
   *    `defaultModel` 是模型解析的第三级），只写盘不重读，界面说「已保存」而这一句话还是旧值。
   *
   * **没改就不写盘**（旧版 `GeneralConfig.write` 的第一句，`general.ts:68-69`）：算出来的那一份与盘上
   * 逐字相同就只重读、不落盘 —— 用户把同一格又存一次不该改文件的时间戳，也不该让盯着这份文件的进程
   * 以为有人在改它。逐字比用 `JSON.stringify`：配置是纯数据，键序由合并那一步定。
   *
   * 交回写完之后的那一份（与 `read()` 同一个形状）。`undefined` 值是「抹掉这一格」：合并后该键还在
   * 但值是 `undefined`，`JSON.stringify` 落盘时把它丢掉 —— 旧版清空默认项（`null` → `undefined`）
   * 走的就是这条。
   *
   * 这里会出什么错（都在 {@link diskDocument} 里拒掉）：盘上那份读不出来、或者不是一份 JSON 对象。
   * 那两种情况下「合并」没有基 —— 照写下去就是把人家的文件换成一份只剩补丁的配置。
   */
  async patch(changes: Partial<Record<string, unknown>>): Promise<Record<string, unknown>> {
    const onDisk = await this.diskDocument();
    const next = normalizeConfig({ ...onDisk, ...changes }, this.seed);
    // 与盘上那份逐字相同：这一笔什么都没改（比如把同一格又存一次），不写盘，但内存要跟上盘
    if (JSON.stringify(next) !== JSON.stringify(onDisk)) await this.file.write(stamped(next));
    await this.reload();
    return this.read();
  }

  /**
   * 磁盘上那一份，作为合并的基。
   *
   * 读不出来（`AppDeps.config` 抛了）与读出来不是对象，是两件事，但对用户是同一句：这一笔不写，
   * 因为写下去会把原来那份换成别的。分类取 `invalid-params` —— 与 `mcp/procedures.ts` 里
   * 「那一层文件读不出来」同一档：这一次调用此刻办不成，人改一下那份文件再试就成。
   */
  private async diskDocument(): Promise<Record<string, unknown>> {
    let raw: unknown;
    try {
      raw = await this.file.read();
    } catch (cause) {
      throw new HostError(
        "invalid-params",
        "config-unreadable",
        `配置文件读不出来，这一次一个字都没写：${describe(cause)}`,
      );
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new HostError(
        "invalid-params",
        "config-unreadable",
        "配置文件里不是一个 JSON 对象，这一次一个字都没写：先把它改对或者删掉再试",
      );
    }
    const document = raw as Record<string, unknown>;
    // 合并的基不是这一代的 → 同样不写（照写下去就是把别人的文件换成我们的配置）
    this.refuseForeign(document, true);
    return document;
  }

  /**
   * 盘上那一份不是这一代的 → 拒（`config-unreadable`，句子是 `app/generation.ts` 那一句）。
   *
   * 两个读者（读进来那一趟与写回之前那一趟）判的是同一件事，所以只这一处；差别只有一句
   * 「这一次一个字都没写」—— `writing` 那一格就是它。
   *
   * 为何不从 `reload()` 里把它当坏文件恢复出厂：那一份不是这一代写的（`app/generation.ts` 的
   * 失效情形），恢复出厂等于替别人把文件换成我们的。
   */
  private refuseForeign(document: Record<string, unknown>, writing: boolean): void {
    const problem = ownGenerationProblem(document, this.at);
    if (problem === null) return;
    throw new HostError(
      "invalid-params",
      "config-unreadable",
      writing ? `这一次一个字都没写：${problem}` : problem,
    );
  }

  /** 会话没有覆盖、定义也没有绑定时用它的那一台；没指就是 null（过渡：转问设置那一域） */
  get defaultModel(): string | null {
    return this.settings.defaultModel;
  }

  /**
   * `imageModels` 这一格：图片模型那几条，按文件里的次序。
   *
   * 运行期只有一个读者：`builtin/GenerateImageTool.ts`。它要的是「配了哪几条、缺省尺寸与质量是什么」，
   * 以及「点名的 id 不在时把现有这几条报出去」。
   * 整格缺席或写坏了（不是数组）就是空表 —— 与 `models` / `endpoints` 同一个读法
   * （`config/normalize.ts:43-46` 那边同样不改写写坏的那一格）：于是「没有图片模型」这件事在出网的
   * 那一刻由工具自己说出来，而不是在读取配置时炸掉整台宿主。
   * 这里会出什么错：这一格没有读者时（修复前就是这样），用户在配置里加了一条图片模型、也点了它做
   * 默认，模型手上却没有一把能画图的工具，而界面上那一行看起来是生效的。
   */
  get imageModels(): readonly ConfigImageModel[] {
    return this.imageModelsValue;
  }

  /** 点名画图时用哪一条图片模型（`defaultImageModel`）；没指就是 null */
  get defaultImageModel(): string | null {
    return this.settings.defaultImageModel;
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

  /** 新建会话不指名助手时跑哪一条定义；没指就是 null */
  get defaultAgent(): string | null {
    return this.settings.defaultAgent;
  }

  /** 起名那一趟点名的模型 id；没指就是 null（按三级解析落到全局默认） */
  get namingModel(): string | null {
    return this.settings.namingModel;
  }

  /** 当前语言的标签（登记里那一列之一，缺省是出厂那一门） */
  get language(): string {
    return this.settings.language;
  }

  /** 一次工具调用交回给模型的正文上限（字符数） */
  get maxToolOutput(): number {
    return this.settings.maxToolOutput;
  }

  /** 自动起名那一格：开还是关 */
  get autoTitle(): boolean {
    return this.settings.autoTitle;
  }

  /** 中断策略三项（两项是设置，第三项是内核那一句） */
  interruptStrategies(): InterruptStrategies {
    return this.settings.interruptStrategies();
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

/** 一格取值在不在那几条里（`normalize.ts` 的同一判据，它那边是私有的） */
function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

/** 一格正数；不是正数就是没给 */
function positiveOf(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

/**
 * `config.json` 的顶层键里认得的那些（{@link Config.reportUnknownFields}）：其余的点名一句。
 *
 * 这一份里有两类：三份实体数据与它们那几格（`endpoints` / `models` / `imageModels` / 两个默认项…），
 * 以及**偏好搬去 `settings.json` 之后留在这一份里的旧位置**（`language` / `autoTitle` / `maxToolOutput` /
 * 两个中断策略 / 五个默认项 / 模块那一格）—— 后者这一期已经不读了（它那一格归 `app.settings` 的登记），
 * 但它们仍是那份文件合法的历史，不能当未知格去点名。它们到第三期迁移时连同 `config/normalize.ts`
 * 一起退场。
 *
 * 加一格核心键要跟上这一行：漏了它，那一格会被点名成「未知格、忽略掉了」，而它其实在用。
 */
const CORE_CONFIG_FIELDS: readonly string[] = [
  GENERATION_FIELD,
  "endpoints",
  "models",
  "imageModels",
  "defaultModel",
  "defaultImageModel",
  "defaultAgent",
  "defaultMigrationModel",
  "namingModel",
  "language",
  "maxToolOutput",
  "autoTitle",
  "abortedMessageStrategy",
  "abortedToolRoundStrategy",
  "abortedToolRoundReason",
  // 模块那一格在 `config.json` 里的旧位置（出厂那一份至今还写着它）：现在归 `app.settings` 的登记
  "autoRefreshTools",
];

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

/** 一个端点条目；`apiKey` 允许是空串（本机端点常常不要钥匙），`baseUrl` 不行 */
function readEndpoint(value: unknown, at: number, log: Log): ConfigEndpoint | undefined {
  const raw = asRecord(value);
  const id = textOf(raw.id);
  if (id === undefined) return undefined;
  // 认不出的键：丢掉并记一行（`TRD.md §4.3` 末句那份口径：未知格不报错也不生效，但要看得见）。
  // 记的是哪一条哪一格 —— 只写「有一个未知格」的话，用户在一条长端点上找不到它。
  for (const key of Object.keys(raw)) {
    if ((ENDPOINT_FIELDS as readonly string[]).includes(key)) continue;
    log.warn(`Cannot read endpoints[${at}].${key} of "${id}": unknown field, ignored`);
  }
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
function endpointSessionHeaderOf(
  value: unknown,
  endpointId: string,
  log: Log,
): string | undefined {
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

/**
 * 深拷贝一份文档：`read()` 交出去的那份不许被改动（改它不会写盘，只会让内存那一份与盘上那份
 * 悄悄分家）。走 JSON 一圈而不是 `structuredClone`：配置就是「要写进 JSON 的形状」，没有 `Date`、
 * 没有函数、没有循环引用 —— 与出厂清单那一块把文档交给装配方时是同一个手法。
 */
function copyOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
