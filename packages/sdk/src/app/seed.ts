/**
 * 出厂清单那**一格依赖的形状**：装配方交给根的那一整份「一份全新数据根该长成什么样」。
 *
 * `TRD.md §12`：出厂清单（端点、模型、图片模型、出厂定义、恢复出厂）是**默认实现**，与业务隔离 ——
 * 只能在构造时注入给 `App`，不得直接引用。这一份就是那个注入口的类型：`AppDeps.seed` 是它，
 * `App.seed` 交回来的也是它，业务那几处（`config/`、`definition/`）读到的永远只有「交进来的那一份」。
 *
 * 正文（那一份出厂文档本身）在 `factory/`，只由 SDK 包根导出给装配方（`packages/host` 的 `assemble`）；
 * 用例与脚本各自写自己最小的一份，于是它们不依赖产品那份。这一份**只有类型与一条判据**，没有正文 ——
 * 业务代码 import 它，不会把出厂清单拖进来。
 *
 * 三条规矩，改这一份之前先读：
 *
 * 1. **这里只有文档，没有运行时对象。** 每一份都是「将要落进 JSON 的那个对象」本身：播种把它写进
 *    数据根，托管同步拿它去合并，「恢复出厂」拿它去比对。所以字段名与形状照**文件**那一版写
 *    （`endpointId`、`modelName`、`capabilities.filesApi` 这些），不是内存里 `Config` 读出来的那几格。
 *    只有一处按旧版的写法写：定义的 `permissions`（四维各一格），本仓的 `permissionsOf` 认这一种。
 * 2. **谁也不许就地改交进来的那一份。** 要拿去写盘的，一律先拷一份（sdk 这一侧在每一处落地前拷，
 *    与 `factory/` 交出来的那一份是深拷贝同一个方向）。改坏了，下一台用同一份的宿主就跟着坏。
 * 3. **不预设模型。** 出厂清单里没有 `defaultModel`，默认 Agent 定义里也没有 `modelId`：三级解析
 *    （会话覆盖 > 定义 > 全局默认）落到哪一级是用户配了密钥之后自己选的事。
 */

/**
 * 出厂清单里一条端点。
 *
 * `capabilities` 这一格 `ConfigEndpoint` 读（`capabilities.filesApi`：「这家端点认 Files API」的判据，
 * 出厂只有 deepseek 打了 `true`）；`providerSessionHeader` 也读（这一段上下文的标识进哪个头，不带它
 * OpenCode Go 那家直接回 400）。
 */
export interface FactoryEndpointDocument {
  readonly id: string;
  readonly name: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly description: string;
  /** 端点能力位；出厂只有 deepseek 声明了 Files API */
  readonly capabilities?: { readonly filesApi: boolean };
  /** 恒定要带的那个 HTTP 头（不是可选项） */
  readonly providerSessionHeader?: string;
}

/**
 * 出厂清单里一条文本模型。字段沿用旧版 `ModelDefinition`：新仓 `Config` 读其中几格
 * （`id` / `name` / `endpointId` / `modelName` / `family` / `vision` / `reasoningLevels` /
 * `defaultParams`），其余几格（`contextWindow`、`maxOutputTokens`、`primary`、`description`）
 * 照旧版写着，因为它们是同一个文件的事实，丢了就补不回来了。
 */
export interface FactoryModelDocument {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;
  readonly modelName: string;
  readonly family: string;
  readonly reasoningLevels?: readonly string[];
  /**
   * 这一行出网时默认带的参数（内核那份封闭语义里认得的那几格，出厂写的是思考档）。
   * 运行期由 `models/resolveModel.ts` 的 `paramsOf` 叠上会话行上的思考档，后者压过它。
   */
  readonly defaultParams?: Readonly<Record<string, string>>;
  /** 本端点的首要模型：首启只选服务商时落的就是它 */
  readonly primary?: boolean;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly vision?: boolean;
  readonly description?: string;
}

/** 出厂清单里一条图片模型 */
export interface FactoryImageModelDocument {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;
  readonly modelName: string;
  readonly defaultSize: string;
  readonly defaultQuality?: string;
  /** 用户接管这一条（`reset` 置回）：同步不再覆盖它 */
  readonly custom?: boolean;
}

/** 一条出厂提示词：文件里存的就是这两格（旧版序列化的是 `Message` 对象，`id` 每次生成都不同） */
export interface FactoryMessageDocument {
  readonly role: string;
  readonly content: string;
}

/**
 * 一条出厂 Agent 定义（不含 `createdAt` / `updatedAt`：那两格是写盘那一刻的事实）。
 *
 * `permissions` 是**旧版文件的形状**：四维各一格，每格 `{ allow: [...] }` 或 `{ deny: [...] }`。
 * 本仓 `definition/Definitions.ts` 的 `permissionsOf` 认这一种形状（它不是旧版独占的，是两种读法都认的
 * 那一种），所以出厂文件只写一遍就够。
 */
export interface FactoryAgentDefinitionDocument {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** 两条用量线（窗口的 40% 触发交接、80% 请求前阻断） */
  readonly tokenThresholds: { readonly handoff: number; readonly guard: number };
  readonly messages: readonly FactoryMessageDocument[];
  /** `true` 表示用户自己声明过这一条：提示词不再同步，一个字节都不动 */
  readonly custom?: boolean;
  readonly permissions: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}

/** 一条出厂 Sub-Agent 定义：多一格「怎么被调用」（函数名 / 说明 / 参数结构） */
export interface FactorySubAgentDefinitionDocument extends FactoryAgentDefinitionDocument {
  readonly function: Readonly<Record<string, unknown>>;
}

/** 出厂那一份 `config.json` */
export interface FactoryConfigDocument {
  readonly endpoints: readonly FactoryEndpointDocument[];
  readonly models: readonly FactoryModelDocument[];
  readonly imageModels: readonly FactoryImageModelDocument[];
  readonly defaultImageModel: string;
  readonly defaultAgent: string;
  readonly defaultMigrationModel: string;
  /** 自动起名：缺省开启（关掉只省一次几十 token 的请求） */
  readonly autoTitle: boolean;
  /**
   * 什么时候自动刷新能力（`ACCEPTANCE.md` 5.19 的三档）：`inner-loop-start`（每次请求之前）/
   * `outer-loop-start`（每处理完一批输入）/ `off`（只有人点了「重新加载」才生效）。
   */
  readonly autoRefreshTools: string;
  /** 工具输出上限（字符数），与 `Config.ts` 的 `DEFAULT_MAX_TOOL_OUTPUT` 同一个数 */
  readonly maxToolOutput: number;
  /** 中断策略两项：出厂「保留已输出的内容」+ 工具轮次整轮进出 */
  readonly abortedMessageStrategy: string;
  readonly abortedToolRoundStrategy: string;
  /** 宿主那一份语言：出厂英文，之后由客户端连上来时同步（方向只有一个：客户端 → 宿主） */
  readonly language: string;
}

/** 出厂那一份 `mcp.json`：业界标准格式，一个键 `mcpServers` */
export interface FactoryMcpConfigDocument {
  readonly mcpServers: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/**
 * 交进根里的那一整套出厂件：四份文件（`config.json` / 默认 Agent / 默认 Sub-Agent / `mcp.json`）。
 *
 * 一份全新数据根要的就是这四样，四样一起交 —— 分开交的话，「哪一份产地是产品」会重新落到业务那几处
 * 各自判：播种要一份、托管同步要一份、恢复出厂要一份，三处各自缺一格就各自编一格。
 *
 * 同步（`config.json` 与 `agents/<id>.json`）与恢复出厂那几条过程要的正文都从这一份取，所以同一个
 * `App` 里四格必须是同一批：`Config` 的基线、播种写下去的、`config.*.reset` 换回去的，是同一份东西。
 */
export interface FactoryDocuments {
  readonly config: FactoryConfigDocument;
  readonly agent: FactoryAgentDefinitionDocument;
  readonly subAgent: FactorySubAgentDefinitionDocument;
  readonly mcp: FactoryMcpConfigDocument;
}

/**
 * 这份文档是不是「只有交进来的那一份出厂清单，没有人配过」：首启播种刚写完的文件就是它。
 *
 * 用途只有一个，见 `Config.empty`：装配者在 `AppDeps.model` 里交一台模型，意思是「这份数据根没有人
 * 配过，先用我这台」。播种之前那条判据是「文档一个键都没有」；播种之后这个状态再也不出现了（首启就有
 * 一份出厂清单），于是判据改成「文档与交进来的那一份逐字相同」—— 同一件事的另一种说法。
 *
 * 基线是**注入的那一份**，不是某个常量：换一套出厂清单的宿主，这条判据跟着它换。
 *
 * **缺键不算改过**：这份文档在这个键表**后来变长**过（出厂那一份加了新格子）。老数据根上那份
 * `config.json` 是在旧版出厂文档上播种的，它缺后加的那几格 —— 那说明的是「它比这一版老」，不是
 * 「有人配过它」。所以判据是「盘上有的每一个键，出厂那份都有、且值相同」：多出来的键（用户自己加的）
 * 与改过的值都算「配过」，唯独缺键（这一版新加的）不算。
 *
 * 键的次序不看（逐键比、不比整串）：JSON 键序是写盘时的顺序，不是谁的决定。
 * 保守方向没变：认不出来就当用户配过，宁可让人自己选模型，也不悄悄换成装配者那台。
 */
export function isSeedOf(document: unknown, seed: FactoryConfigDocument): boolean {
  if (typeof document !== "object" || document === null || Array.isArray(document)) return false;
  const factory = seed as unknown as Record<string, unknown>;
  const actual = document as Record<string, unknown>;
  return Object.entries(actual).every(
    (entry) =>
      Object.hasOwn(factory, entry[0]) &&
      JSON.stringify(entry[1]) === JSON.stringify(factory[entry[0]]),
  );
}
