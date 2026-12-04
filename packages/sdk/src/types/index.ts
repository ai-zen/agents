import type {
  AgentNS,
  AbortedMessageStrategy,
  AbortedToolRoundStrategy,
  ChatParams,
  ReasoningLevel,
} from "@ai-zen/agents-core";
import type { AutoRefreshWhen } from "../agent-plugins/AutoRefreshToolsPlugin.js";
import type { LogSink } from "../shared/logger.js";

/** 工具刷新的三个档位（`off` = 不装插件，由装配方判） */
export type AutoRefreshToolsWhen = AutoRefreshWhen | "off";

export type PermissionPolicy = { allow: string[] } | { deny: string[] };

export interface AgentPermissions {
  tools?: PermissionPolicy;
  skills?: PermissionPolicy;
  mcps?: PermissionPolicy;
  subagents?: PermissionPolicy;
}

/**
 * 端点能力声明 —— 决定「本地文件 → 内容块」时走哪条传输路径。
 *
 * 用显式能力位而不是按端点 id 判断：用户改一下端点 id 不会让上传路径失效，
 * 新端点只要声明能力即可享受上传。
 */
export interface EndpointCapabilities {
  /**
   * 是否支持 OpenAI 兼容的 Files API（`POST {baseUrl}/files`，`purpose=user_data`）。
   * 为 true 时本地文件优先上传并以 `file` 块（file_id）发送；否则走 base64 内联。
   */
  filesApi?: boolean;
}

/**
 * 模型族名的合法取值见 `models/registry.ts` 的 `MODEL_FAMILIES`。
 *
 * 族名是一次**选择**（这个模型用哪种方言说话），不是对形状的描述：形状在方言类里。
 */
export type ModelFamily = string;

export interface EndpointDefinition {
  id: string;
  name: string;
  baseUrl: string;
  /** 明文存储：文件权限 600 由用户保证 */
  apiKey: string;
  description?: string;
  /**
   * 把这一段上下文的标识放进哪个请求头（可选）。
   *
   * 有些服务方靠一个稳定的会话标识做流量路由与 prompt 前缀缓存，且要求它出现在指定头里
   * （OpenCode Go 就要 `x-opencode-session`，不带直接 400）。写了这一格，对这个端点的每个
   * 请求都会把当前的 `providerSessionId` 填进这个头；没写就一个字节都不多带。
   *
   * 与 `headers` 的关系：`headers` 里写了同名的键，以那里为准（那是用户显式设的值）。
   */
  providerSessionHeader?: string;
  /**
   * 每次请求都带上的自定义头（可选）。
   *
   * 有些 OpenAI 兼容的服务方靠请求头认人、或者要求带一个会话标识。这类头没有别处可写 —— 它们
   * 不是凭证（不进 `apiKey`），也不是某个模型独有（不归模型表），所以挂在端点这一级。
   *
   * 与 `Authorization` 的关系：`apiKey` 仍然管鉴权，这里给的是额外的那几格；同名时以这里为准。
   */
  headers?: Record<string, string>;
  /** 能力声明（缺省视为无特殊能力） */
  capabilities?: EndpointCapabilities;
}

/**
 * 上下文用量阈值 —— 与模型的真实窗口无关，只描述「用量到了这条线该怎么办」。
 *
 * 两个阈值语义不同，消费方也不同：
 *   - `handoff`：软线。`AutoMigratePlugin` 在 agent 闲下来之后拿 `usage.prompt_tokens` 比它，
 *     超过即触发任务交接（交接本身还要再发 1~2 次请求，所以这条线必须留足余量）。
 *   - `guard`：硬线。`ContextGuardPlugin` 在每次请求前比它，超过即拒掉这一次请求
 *     （`onInnerLoopStart` 返回理由 → core 报 `denied`，这一次请求压根没发出去）——
 *     这是最后一道保护，宁可报错也不要发出必然失败的请求。
 *
 * 建议 `guard ≈ handoff × 1.5`，给交接留出缓冲；两者都是绝对值，配置里写多少就是多少，
 * 不做任何倍数换算（阈值就该是能直接读懂的数字）。
 */
export interface TokenThresholds {
  handoff: number;
  guard: number;
}

export interface ModelDefinition {
  id: string;
  name: string;
  endpointId: string;
  /** 发送给 API 的模型名（不填则用 id） */
  modelName?: string;
  /**
   * 模型的真实上下文窗口（官方清单里的 `limit.context`，单位 token）。
   *
   * 与 `tokenThresholds` 是两件事：那两条线是「什么时候该交接 / 什么时候不许再发」的产品取值，
   * 这里是对方声明的物理上限。只作事实记录，运行期不拿它算阈值。
   */
  contextWindow?: number;
  /** 单次响应最多能出多少 token（官方清单里的 `limit.output`） */
  maxOutputTokens?: number;
  /**
   * 这个模型说哪种方言 —— 指向 `models/registry.ts` 里的族名（如 `deepseek-chat`）。
   *
   * 必填，无缺省：缺了就报 `config_invalid`。不归一化、不按端点猜 —— 猜出来的那一份发出去，
   * 是替用户选了他没选的形状。
   */
  family: string;
  /**
   * 这个模型这一行的默认参数（封闭语义）。
   *
   * 厂商键（`thinking` / `reasoning_effort` / `provider_options`）不写在这里：那是方言的事。
   */
  defaultParams?: ChatParams;
  /**
   * 这个模型能选哪几档思考。
   *
   * 是事实而不是策略：不在表里的档位就是不能用，没有单独的「能否关闭思考」开关 ——
   * 表里没有 `off` 就不能关（如智谱 GLM-5.3 系，官方原文「其余输入将报错」）。
   */
  reasoningLevels?: ReasoningLevel[];
  /** 思考以什么形式回到客户端：明文 / 摘要 / 只有凭证 */
  reasoningVisibility?: "text" | "summary" | "encrypted";
  /** 是否支持图片输入；`view_image` 与本地图片退化为文本提示的判定都看它 */
  vision?: boolean;
  /**
   * 是不是它所在端点的首要模型（一个端点最多一条）。
   *
   * 语义：首次配置只要选服务商（端点）、不必再挑模型 —— 客户端拿这一位把「填完密钥之后该把
   * 哪个模型设成默认」这件事问出来。与 `reasoningLevels` 同一套口径：跨客户端共享的应用层
   * 元数据，SDK 不解释（既不影响请求参数，也不影响运行行为），只保证它能随模型配置一起
   * 读写与出厂同步。
   *
   * 缺省（或不写）= 不是首要模型；同一端点上出现多条 `primary` 时以清单里靠前的那条为准
   * （`normalize.ts` 的收敛规则）。用户自建模型可以标它，自建端点也可以不标。
   */
  primary?: boolean;
  description?: string;
  version?: number;
}

/** Agent 定义，有 function 字段时为 SubAgent */
export interface AgentDefinition {
  /** 唯一标识；文件名 = id.json */
  id: string;
  name: string;
  description?: string;
  /** 预设消息（至少一条 system） */
  messages: AgentNS.Message[];
  /**
   * 绑定模型 id —— 三级解析的第二级（`createAgent` 里唯一一处实现）：
   * ` 会话级覆盖 > 本字段 > AppConfig.defaultModel`。
   *
   * 日常在用的模型写在这里（`/model --agent` 写的就是它）；缺省时落到配置层的兜底模型
   * —— 三级都空时 `createAgent` 才报错（带上 agentId）。
   */
  modelId?: string;
  /**
   * 交接线（软）与守卫线（硬），单位 token。**必填**。
   *
   * 它是策略，不是事实：同一个模型可以被一个每轮都要长上下文的 agent 和一个短任务 agent 共用，
   * 两条线该画在哪里是 agent 的事。模型那一行只声明窗口（`contextWindow`）。
   *
   * 必填的意思是「没有缺省」：不写就没有触发线，那不是一个设计意图，是当初没人写。老配置里的
   * 值由一次显式迁移落到这里（见 `ConfigManager.ensureAgentThresholds`）。
   */
  tokenThresholds: TokenThresholds;
  /**
   * Agent 级模型参数覆盖，浅合并进模型的 `defaultParams`。
   *
   * 两份都是封闭语义（`ChatParams`）：档位是档位、上限是上限，不写厂商键。于是同一个模型可以
   * 给不同 Agent 配不同强度（编程 Agent `{ reasoningLevel: "max" }`、闲聊 Agent
   * `{ reasoningLevel: "off" }`），而模型自身的 `defaultParams` 不动。
   */
  modelParams?: ChatParams;
  permissions?: AgentPermissions;

  // 以下有则视为 SubAgent
  function?: AgentNS.FunctionDefine;

  createdAt: string;
  /** ISO 8601 */
  updatedAt: string;
  version?: number;
  /**
   * 是否用户自定义。
   *
   * 为 true 时 SDK 初始化不会同步/替换该 Agent 的内置内容（如默认提示词）；
   * 缺省（或为 false）时，初始化会以出厂定义同步其提示词，其余字段保留。
   */
  custom?: boolean;
}

export interface ImageModelDefinition {
  id: string;
  name: string;
  endpointId: string;
  modelName: string;
  description?: string;
  defaultSize?: string;
  defaultQuality?: string;
  /**
   * 这一条归用户：写了就归你，从此不再被出厂清单覆盖。
   *
   * 与文本模型的归属不是一套：文本模型的归属是「这个端点在不在目录里」（族与窗口是代码才知道的
   * 事实，用户填不出来），而图片模型没有这类事实 —— 它只是一组填得出来的字段，所以归属记在
   * 这一行自己身上：任何一次写入把它置 `true`，`reset` 把它置回 `false`（重新归入出厂）。
   *
   * 缺省（或不写）= 出厂托管：出厂清单里有同 id 的那条就换成代码那份（发版能改进它），
   * 不在清单里就是用户自己加的。
   */
  custom?: boolean;
  version?: number;
}

/** config.json 结构 */
export interface AppConfig {
  endpoints: EndpointDefinition[];
  models: ModelDefinition[];
  imageModels?: ImageModelDefinition[];
  defaultImageModel?: string;
  /** 默认 Agent ID（CLI/Desktop 使用） */
  defaultAgent?: string;
  /**
   * 全局兜底模型 id —— 三级解析的最后一级（解析顺序的唯一实现在 SDK 的
   * `createAgent` / `resolveModel`）：` 会话级覆盖 > AgentDefinition.modelId > 本字段 `。
   *
   * 它不是主真相源：日常在用的模型写在 Agent 定义上，这里只在 Agent 没绑模型
   * 时兜底（用户清掉了某个 Agent 的 `modelId`，仍希望整个应用有个能跑的模型）。
   * 三级都拿不到时 `createAgent` 直接报错并带上 agentId —— 绝不静默挑一个出厂模型
   * 顶上（那会变成「界面写着 A、请求和账单落在 B」）。
   *
   * 出厂配置不写这个字段：出厂默认 Agent 自带 `modelId`，兜底层留给用户自己声明。
   */
  defaultModel?: string;
  defaultMigrationModel?: string;
  /**
   * 给新会话自动取名的模型 ID（缺省回落到 `defaultModel`）。
   *
   * 起名是一次性、不流式、不带工具的调用，用小模型就够；与「迁移模型」
   * 分开是因为两者要求不同：迁移要能处理长上下文，起名只要几十个 token。
   */
  namingModel?: string;
  /**
   * 宿主那一份语言：用户可见的文本在产生那一刻就按它渲染。
   *
   * 语言是用户的属性，不是连接的属性（这个项目是单用户）：宿主只有这一份，任何一端连上来看到的
   * 都是同一种语言。客户端自己那份（界面用哪一种是它自己的事）与这一格无关。
   *
   * 取值 `en` / `zh`。出厂文件里写着 `en`（`DEFAULT_APP_CONFIG`）；老文件缺这一格时消费方按 `en`
   * 算（`GeneralConfig.language`）—— 两处取值相同，不会漂。谁把自己的语言写进来：客户端连上之后
   * 同步一次（方向只有一个：客户端 → 宿主）。
   */
  language?: "en" | "zh";
  /**
   * 自动给新会话起标题（缺省视为开启；出厂配置写 `true`）。
   *
   * 「缺省视为开启」的唯一判定在消费方（服务端 `AutoTitle`）的 `title === false` 那一处：
   * 老配置里没有这个字段，用户的意图显然是「按出厂的样子跑」，而不是「关掉一个他不知道的功能」。
   * 所以这里不做迁移补齐 —— 补了就有两处定义默认值（迁移里的 `true` 与消费方的 `?? true`），
   * 迟早有一处先漂。
   *
   * 关掉它只是想省下每段新会话那一次几十 token 的请求；不影响手工改名（`session.rename`）。
   */
  autoTitle?: boolean;
  /**
   * 工具输出上限（字符数），缺省取 32768。
   *
   * 工具本次输出超过该值时，由工具自身的保护策略处置（落盘或仅警告），
   * 避免超长输出超出上下文容量。仅作用于"输出"，与工具的读取阈值无关
   * （如 read/find_text 对 300KB 文件的读取上限）。
   */
  maxToolOutput?: number;

  /**
   * 被中断的 assistant 消息（已输出的思考 / 正文）如何处置。
   *
   * - `keep`：保留已输出的部分（恢复为 `Completed`）—— 模型下一次请求能接着半截往下说，
   *   不会「失忆重来」。出厂默认。
   * - `drop`：丢弃（保持 `Aborted`，不进下一次请求的上下文）。core 的库级默认。
   *
   * 只管不带工具调用的消息；工具轮次由 {@link abortedToolRoundStrategy} 决定。
   * 缺省时由 `createAgent()` 回落 core 默认值（`drop`），出厂配置已写 `keep`。
   */
  abortedMessageStrategy?: AbortedMessageStrategy;

  /**
   * 被中断 / 结果不完整的工具轮次如何归一。
   *
   * - `fill`：保留整轮（assistant 恢复为 `Completed`，未完成的结果补原因）—— 出厂默认，
   *   服务端要求「N 个 tool_calls 对 N 条结果」，整轮进出才不会报错。
   * - `drop`：整轮出列（assistant 与其结果都不发给模型）。
   *
   * 缺省时由 `createAgent()` 回落 core 默认值（`fill`）。
   */
  abortedToolRoundStrategy?: AbortedToolRoundStrategy;

  /**
   * 刷新工具清单（MCP server / skill / 用户工具）的时机。
   *
   * - `inner-loop-start`：`onInnerLoopStart`，每次请求前刷（每次工具回合都能看见新装的
   *   能力）。出厂默认；
   * - `outer-loop-start`：`onOuterLoopStart`，每一批事件开头刷一次（一批一次），
   *   要等下一次被叫起来才生效，开销最小；
   * - `off`：不刷，只靠 `/reload`。
   *
   * 缺省（`undefined`）按 `inner-loop-start` 算 —— 装配方读它时不要写「undefined 就不装」。
   */
  autoRefreshTools?: AutoRefreshToolsWhen;
}

/**
 * Files API 上传函数签名（默认实现走 OpenAI SDK 的 `POST {baseUrl}/files`）。
 *
 * 出网动作做成可注入的依赖，而不是让测试去 mock `openai` 模块：模块级 mock 在
 * `isolate: false` 的共享模块图里会因加载顺序失效（谁先把真实 SDK 拉进缓存，
 * 后注册的 mock 就再也不生效）。
 */
export type UploadFn = (input: {
  endpoint: EndpointDefinition;
  data: Uint8Array;
  filename: string;
  signal?: AbortSignal;
}) => Promise<string>;

/** 图片生成函数签名（默认实现走 OpenAI SDK 的 `images.generate`） */
export type GenerateImageFn = (input: {
  endpoint: EndpointDefinition;
  /** 发给端点的图片模型名（`ImageModelDefinition.modelName ?? id`） */
  model: string;
  prompt: string;
  size?: string;
  quality?: string;
  signal?: AbortSignal;
}) => Promise<{
  created?: number;
  /**
   * 端点返回的图片列表。二选一：
   *   - `url`：临时图片链接（多数厂商）；
   *   - `b64_json`：base64 内联（部分模型只返回它），由工具落盘后给出本地路径。
   */
  data?: { url?: string; b64_json?: string }[];
}>;

/**
 * 外部依赖注入点 — 所有出网动作的唯一出口。
 *
 * 缺省（不传）时全部走真实 OpenAI SDK；测试与宿主（CLI / Desktop）可按需替换，
 * 这样业务代码里的网络调用不再需要用 `vi.mock("openai")` 去打穿模块图。
 */
export interface ToolEnvDeps {
  /** 上传文件到端点 Files API，默认 `POST {baseUrl}/files`（purpose=user_data） */
  upload?: UploadFn;
  /** 调用端点生成图片，默认 `client.images.generate` */
  generateImage?: GenerateImageFn;
  /**
   * 按 id 取一份 Asset 的字节。Asset 库是宿主的财产，SDK 不认识它；这一格是「发出去之前按当前模型
   * 重建内容段」唯一需要外部给的东西。
   *
   * 取不到（那份 Asset 已经不在）就回 `undefined`，不抛：发送前的那一步要把它换成一句
   * 「附件已不在」的文本，而不是让整次请求失败。
   */
  readAsset?: (assetId: string) => { bytes: Uint8Array; mime: string; name?: string } | undefined;
}

/**
 * 工具环境 — Scope 的能力插件在实例化内置工具时注入的环境信息。
 *
 * cwd 是相对路径解析的基准（每个 Scope 对应一个工作目录）；
 * config 供需要模型/端点配置的工具（如 generate_image）使用。
 */
export interface ToolEnv {
  cwd: string;
  config: AppConfig;
  deps?: ToolEnvDeps;
  /**
   * 日志口（可选）。后台任务的结果投不回去时，那一行从这里记；不注入就什么都不写。
   *
   * 这类失败没有别的去处：发起任务的工具调用当场就返回了，等结果回来时也没有任何一个
   * 调用点可以接住它。
   */
  log?: LogSink;
}

export type McpConnectionState = "disconnected" | "connecting" | "connected" | "error";

export interface McpServerDefinition {
  id: string;
  transport: "stdio" | "http" | "sse";
  /** 是否禁用，默认为 false */
  disabled?: boolean;
  /** 服务器描述（供 load_mcp 呈现给 LLM，非连接必需） */
  description?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  // oauth 只在 http 传输下有效
  oauth?: {
    authorizationUrl: string;
    tokenUrl: string;
    clientId: string;
    clientSecret?: string;
    scope?: string;
  };
}

/** 图标（MCP 规范 Icons） */
export interface McpIcon {
  src: string;
  mimeType?: string;
  sizes?: string[];
  theme?: "light" | "dark";
}

/** 注解（MCP 规范 Annotations） */
export interface McpAnnotations {
  audience?: ("user" | "assistant")[];
  /** 0.0-1.0 */
  priority?: number;
  /** ISO 8601 */
  lastModified?: string;
}

/** load_mcp 成功后返回的工具/资源/提示/技能清单 */
export interface McpServerManifest {
  tools: McpToolDef[];
  resources: McpResourceDef[];
  prompts?: McpPromptDef[];
  /** 技能（MCP Skills 扩展）：服务端没声明这个扩展时一个都没有 */
  skills?: McpSkillDef[];
}

/**
 * 技能定义（MCP Skills 扩展，SEP-2640）：一个技能是一个目录 —— `SKILL.md` 加可选附属文件。
 *
 * 字段原样取自 `skills/list` 的条目：技能的内容仍然走 `resources/read`，所以附属文件的 uri 必须
 * 一并交出去（模型读到正文里的 `references/x.md` 之后，要拿它换成一条能读的 uri）。
 *
 * 技能的身份是服务器加 `uri`；`name` 只是标签，不保证跨服务器唯一。
 */
export interface McpSkillDef {
  /** 这个技能 `SKILL.md` 的 uri */
  uri: string;
  /** `SKILL.md` 的 YAML frontmatter 原样（`name` / `description` 通常就在里面） */
  frontmatter: Record<string, unknown>;
  /** 完整文件清单（含 `SKILL.md` 自己）；服务器现生成内容时是 `"dynamic"` */
  resources: McpSkillFile[] | "dynamic";
}

export interface McpSkillFile {
  uri: string;
  digest: string;
  size: number;
}

/** 工具定义（MCP 规范 Tools） */
export interface McpToolDef {
  name: string;
  title?: string;
  description: string;
  icons?: McpIcon[];
  /** 参数 JSON Schema */
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: McpAnnotations;
  /** 这个工具怎么对待任务：不声明就是 `forbidden` */
  execution?: {
    taskSupport?: "forbidden" | "optional" | "required";
  };
}

/** 资源定义（MCP 规范 Resources） */
export interface McpResourceDef {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  /** 字节大小 */
  size?: number;
  icons?: McpIcon[];
  annotations?: McpAnnotations;
}

/** 提示模板定义（MCP 规范 Prompts） */
export interface McpPromptDef {
  name: string;
  title?: string;
  description?: string;
  arguments?: {
    name: string;
    description?: string;
    required?: boolean;
  }[];
}
