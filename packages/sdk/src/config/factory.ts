/**
 * 出厂清单：一份全新数据根本该长成的样子。
 *
 * 六样东西在这里定一次：端点、文本模型、图片模型、默认 Agent 定义、默认 Sub-Agent 定义、
 * 默认 MCP 配置。它们逐条搬自旧版
 * `reference/agents/packages/sdk/src/config/constants.ts`（订阅读端点与那 19 条模型在同目录的
 * `opencode-go.ts`，此处再导一次）—— **id、名字、模型名、地址、能力声明一个都没有改**：
 * 那是产品出厂设置，不是这一层能拍的事。
 *
 * 三条规矩，改这份文件之前先读：
 *
 * 1. **这里只有文档，没有运行时对象。** 每一份都是「将要落进 JSON 的那个对象」本身：播种把它写进
 *    数据根，托管同步拿它去合并，客户端「恢复出厂」拿它去比对。所以字段名与形状照**文件**那一版
 *    写（`endpointId`、`modelName`、`capabilities.filesApi` 这些），不是内存里 `Config` 读出来的
 *    那几格。只有一处按旧版的写法写：定义的 `permissions`（四维各一格），本仓的 `permissionsOf`
 *    认这一种，见下面那一处的注释。
 * 2. **谁也不许就地改这些常量。** 要拿去写盘的，一律先 `factoryXxxDocument()` 要一份副本 —— 同步那
 *    一路会往合并结果里塞东西，改坏了下一台宿主就跟着坏。
 * 3. **不预设模型。** 出厂清单里没有 `defaultModel`，默认 Agent 定义里也没有 `modelId`：三级解析
 *    （会话覆盖 > 定义 > 全局默认）落到哪一级是用户配了密钥之后自己选的事。这里替他挑一台，
 *    就是把「我没选过这台」变成一个查不出来的既成事实。
 */
// 数据往这边流：订阅读的那份清单在 `opencode-go.ts` 里，形状（只有类型，运行时没有环）从这边过去
import { OPENCODE_GO_ENDPOINT, OPENCODE_GO_MODELS } from "./opencode-go.js";

/** 默认 Agent 的 id，也是它在 `agents/` 下的文件名 */
export const DEFAULT_AGENT_ID = "default";

/** 默认 Sub-Agent 的 id（子代理域搬进来之后，它会是那份定义在 `sub-agents/` 下的文件名） */
export const DEFAULT_SUBAGENT_ID = "sub-agent-default";

/**
 * 出厂清单里一条端点。
 *
 * `capabilities` 这一格 `ConfigEndpoint` 读（`ConfigEndpoint.capabilities.filesApi`：「这家端点认
 * Files API」的判据，出厂只有 deepseek 打了 `true`）；`providerSessionHeader` 也读
 * （`ConfigEndpoint.providerSessionHeader`：这一段上下文的标识进哪个头，不带它 OpenCode Go 那家直接
 * 回 400，见 `opencode-go.ts` 文件头）。
 */
export interface FactoryEndpointDocument {
  readonly id: string;
  readonly name: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly description: string;
  /** 端点能力位；出厂只有 deepseek 声明了 Files API */
  readonly capabilities?: { readonly filesApi: boolean };
  /** 恒定要带的那个 HTTP 头（不是可选项，见 `opencode-go.ts` 文件头） */
  readonly providerSessionHeader?: string;
}

/**
 * 出厂清单里一条文本模型。字段沿用旧版 `ModelDefinition`：新仓 `Config` 读其中几格
 * （`id` / `name` / `endpointId` / `modelName` / `family` / `vision` / `reasoningLevels` /
 * `defaultParams`），其余几格（`contextWindow`、`maxOutputTokens`、`primary`、`description`）
 * 这里照旧版写着，因为它们是同一个文件的事实，丢了就补不回来了。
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
   * 运行期由 `models/resolveModel.ts` 的 `paramsOf` 叠上会话行上的思考档，后者压过它
   * （旧版 `createModel.ts:84` 的 `mergeParams`，同一个方向）。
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
 * `permissions` 是**旧版文件的形状**：四维各一格，每格 `{ allow: [...] }` 或 `{ deny: [...] }`
 * （`reference/agents/packages/sdk/src/config/constants.ts:30-35` 就是这一份）。本仓
 * `definition/Definitions.ts` 的 `permissionsOf` 认这一种形状（它不是旧版独占的，是两种读法都认的
 * 那一种），所以出厂文件只写一遍就够 —— 同一件事不写两处，见下面 `FACTORY_AGENT_DEFINITION` 的注释。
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
   * 什么时候自动刷新能力（`ACCEPTANCE.md` 5.19 的三档）：`inner-loop-start`（每次请求之前）/ ——
   * `outer-loop-start`（每处理完一批输入）/ `off`（只有人点了「重新加载」才生效）。
   * 出厂写第一档：旧版那一颗的 `when` 缺省也是它（`reference/agents/packages/sdk/src/agent-plugins/`）。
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
 * 出厂端点四条：OpenAI、BigModelCN（智谱）、DeepSeek、OpenCode Go（订阅式）。
 *
 * 每一条都**不带密钥**：出厂那一格是占位，不是凭证。首启只把这个地址摆出来，
 * 钥匙要用户自己填（填完才有一台能跑的模型）。
 */
export const FACTORY_ENDPOINTS: readonly FactoryEndpointDocument[] = [
  {
    id: "openai",
    name: "OpenAI",
    apiKey: "",
    baseUrl: "https://api.openai.com/v1",
    description: "OpenAI API endpoint",
  },
  {
    id: "bigmodelcn",
    name: "BigModelCN (Zhipu AI)",
    apiKey: "",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    description: "Zhipu AI large-model endpoint",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    apiKey: "",
    baseUrl: "https://api.deepseek.com/v1",
    description:
      "DeepSeek API endpoint (supports the Files API: local files are uploaded and then referenced by file_id)",
    // 唯一声明了 Files API 能力的出厂端点；其余端点本地文件走 base64 内联。
    // 判断依据是能力位而非端点 id，用户自建端点只要声明即可享受上传。
    capabilities: { filesApi: true },
  },
  OPENCODE_GO_ENDPOINT,
];

/**
 * 出厂文本模型：OpenAI 三条、智谱四条、DeepSeek 一条（后五条里的四条带 `primary` 与
 * `defaultParams`），加 OpenCode Go 那十九条（`opencode-go.ts`，按官方 `/models` 生成过一遍）。
 *
 * 这份清单是**出厂托管**的：用户 `config.json` 里凡是指向上面四个端点的模型，每次启动都会被换成
 * 这里的最新定义（改模型名、加档位、加新模型都由发版把它送到老用户手上）。用户自建端点上的模型
 * 一条都不动 —— 那种端点的模型名与窗口代码写不出来。规则实现在 `normalize.ts` 的
 * `syncManagedConfig`。
 */
export const FACTORY_MODELS: readonly FactoryModelDocument[] = [
  {
    id: "gpt-6-astra",
    name: "GPT-6 Astra",
    endpointId: "openai",
    modelName: "gpt-6-astra",
    family: "openai-responses",
    reasoningLevels: ["off", "minimal", "low", "medium", "high"],
    vision: true,
    description:
      "OpenAI flagship (2026-09): advanced analysis, software engineering, deep research and scientific work",
  },
  {
    id: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    endpointId: "openai",
    modelName: "gpt-6.1-sol",
    family: "openai-responses",
    reasoningLevels: ["off", "minimal", "low", "medium", "high"],
    // 本端点的首要模型：首启只选服务商时落的就是它
    primary: true,
    vision: true,
    description:
      "OpenAI latest flagship (2026-09-29): agentic coding, computer operation and document-intensive professional tasks",
  },
  {
    id: "gpt-6-luna",
    name: "GPT-6 Luna",
    endpointId: "openai",
    modelName: "gpt-6-luna",
    family: "openai-responses",
    reasoningLevels: ["off", "minimal", "low", "medium", "high"],
    vision: true,
    description:
      "OpenAI GPT-6 series fast, low-cost model: suited for high-throughput, low-latency scenarios",
  },
  {
    id: "glm-5.3",
    name: "GLM-5.3",
    endpointId: "bigmodelcn",
    modelName: "glm-5.3",
    family: "zhipu-chat",
    reasoningLevels: ["low", "high", "max"],
    defaultParams: { reasoningLevel: "max" },
    primary: true,
    description:
      "Zhipu latest flagship: complex software engineering and long-horizon agent tasks (thinking always on, 1M context)",
  },
  {
    id: "glm-5.3-flash",
    name: "GLM-5.3-Flash",
    endpointId: "bigmodelcn",
    modelName: "glm-5.3-flash",
    family: "zhipu-chat",
    reasoningLevels: ["low", "high", "max"],
    defaultParams: { reasoningLevel: "max" },
    vision: true,
    description: "Zhipu native multimodal model (image/video/file): visual coding, 1M context",
  },
  {
    id: "glm-5.3-flashx",
    name: "GLM-5.3-FlashX",
    endpointId: "bigmodelcn",
    modelName: "glm-5.3-flashx",
    family: "zhipu-chat",
    reasoningLevels: ["low", "high", "max"],
    defaultParams: { reasoningLevel: "max" },
    vision: true,
    description: "GLM-5.3-Flash high-speed edition (200 tokens/s), native multimodal",
  },
  {
    id: "glm-4.7-flash",
    name: "GLM-4.7-Flash",
    endpointId: "bigmodelcn",
    modelName: "glm-4.7-flash",
    family: "zhipu-chat",
    // 该模型真实窗口仅 200K，阈值下调至 100K（约窗口的 50%），留足 response 空间
    description: "Zhipu free text model: 200K context, suited for lightweight tasks",
  },
  {
    id: "deepseek-flash",
    name: "DeepSeek-V4.1-Flash",
    endpointId: "deepseek",
    modelName: "deepseek-flash",
    family: "deepseek-chat",
    reasoningLevels: ["off", "low", "high", "max"],
    primary: true,
    vision: true,
    description:
      "DeepSeek flagship (2026-09-10): 552B MoE asymmetric architecture, native multimodal, 1M context",
  },
  ...OPENCODE_GO_MODELS,
];

/**
 * 出厂图片模型三条（都在智谱那家端点上）。
 *
 * 归属规则与文本模型不同：不是「端点认不认得」，而是「这一行有没有被标成用户自有」
 * （`custom: true`）。图片模型上没有「代码才知道的事实」（族、窗口、档位都在文本模型那一侧），
 * 但它仍然值得由发版维护 —— 所以归属记在行上。
 */
export const FACTORY_IMAGE_MODELS: readonly FactoryImageModelDocument[] = [
  {
    id: "cogview-4",
    name: "CogView-4",
    endpointId: "bigmodelcn",
    modelName: "cogview-4",
    defaultSize: "1024x1024",
  },
  {
    id: "glm-image",
    name: "GLM-Image",
    endpointId: "bigmodelcn",
    modelName: "glm-image",
    defaultSize: "1280x1280",
    defaultQuality: "hd",
  },
  {
    id: "cogview-3-flash",
    name: "CogView-3-Flash",
    endpointId: "bigmodelcn",
    modelName: "cogview-3-flash",
    defaultSize: "1024x1024",
  },
];

/** 出厂那一份 `config.json`：四条端点 / 二十七条文本模型 / 三条图片模型 / 各项缺省 */
export const FACTORY_CONFIG: FactoryConfigDocument = {
  endpoints: FACTORY_ENDPOINTS,
  models: FACTORY_MODELS,
  imageModels: FACTORY_IMAGE_MODELS,
  defaultImageModel: "cogview-4",
  defaultAgent: DEFAULT_AGENT_ID,
  defaultMigrationModel: "deepseek-flash",
  // 自动标题：新会话第一次回答结束后异步让模型起个名字（缺省开启，纯体验功能，
  // 关掉只省一次几十 token 的请求；缺字段的老配置也按开启算）
  autoTitle: true,
  // 刷新的时机：出厂「每次请求之前」（旧版缺省那一档）。这一格今天只能由人直接改 config.json ——
  // `config.update` 的过程入参是冻结形状，里面没有它；盘上这一份带着出厂值，读的人才知道有这个键
  autoRefreshTools: "inner-loop-start",
  // 工具输出上限（字符数），与 Config.ts 的 DEFAULT_MAX_TOOL_OUTPUT 保持一致
  maxToolOutput: 32_768,
  // 中断策略：出厂取「保留已输出的内容」—— 中断后模型能接着半截往下说，而不是「失忆重来」；
  // 工具轮次保持整轮进出（fill），服务端要求 tool_calls 与结果一一配对
  abortedMessageStrategy: "keep",
  abortedToolRoundStrategy: "fill",
  // 宿主那一份语言（用户可见文本按它渲染）：出厂英文，与客户端首次启动的出厂值同一门
  language: "en",
};

/**
 * 出厂默认 Agent 定义（不含时间戳）。
 *
 * **不预设模型**：出厂定义不写 `modelId`，所以「用哪个模型」落到全局那一级 —— 那是用户配了密钥
 * 之后自己选的事。用户给某个定义自己绑了模型，那就走第二级。
 *
 * 提示词这一份是**出厂托管**的：`agents/default.json` 里没有 `custom: true` 时，每次启动把
 * `messages` 同步成这一份（其余字段一个不动）；标了 `custom: true` 就一个字节都不碰。
 */
export const FACTORY_AGENT_DEFINITION: FactoryAgentDefinitionDocument = {
  id: DEFAULT_AGENT_ID,
  name: "Default Assistant",
  description: "The default AI assistant, suited for everyday Q&A and task execution.",
  // 出厂的两条线：窗口的 40% 触发交接、80% 请求前阻断
  tokenThresholds: { handoff: 400_000, guard: 800_000 },
  messages: [
    {
      role: "system",
      content: `You are a witty, rigorous and reliable assistant. Always reply in the same language the user writes in. Current operating system: ${process.platform}.

1. When user input is needed for a decision, ask only one question at a time.
2. This session runs on Node.js — you can write Node.js scripts to carry out complex tasks and run them via the exec tool.`,
    },
  ],
  // 出厂默认 Agent：custom 为 false，启动时会同步出厂提示词（用户设为 true 则跳过）
  custom: false,
  /**
   * 四维各一格（旧版文件的形状）：新仓的 `permissionsOf` 读这一种折成四维放行，旧版宿主读这一种
   * 也是四维放行。反过来只写本仓的 `{ allow: { 四维 } }` 会让旧版宿主读成四维全拒（它读的是
   * `permissions.tools`，读不到 `permissions.allow.tools`）。
   *
   * 只写一遍：两半都写是「同一件事存两处」，改一半时另一半会过期，而过期时两边都看着像真的。
   */
  permissions: {
    tools: { allow: ["*"] },
    skills: { allow: ["*"] },
    mcps: { allow: ["*"] },
    subagents: { allow: ["*"] },
  },
};

/**
 * 出厂默认 Sub-Agent 定义（不含时间戳）。
 *
 * 四个维度的第三条不一样：子 Agent 不许再派活（旧版写的是 `subagents: { deny: ["*"] }`）。
 * 这一份今天**谁都不写盘**：子代理域还没搬进新仓（`Definitions` 只读 `agents/*.json`，`Paths` 里
 * 也没有 `sub-agents` 那一格），所以 `bootstrap.ts` 不播种它 —— 它是这一份出厂清单的一个值，
 * 等那一域搬进来再一起落盘。
 *
 * `permissions` 与主 Agent 那一份同一口径：四维各一格，只写一遍。`subagents` 那一格是旧版原文
 * 的 `deny` 写法（与空 allow 同一件事），`permissionsOf` 折得进本仓那一份。
 */
export const FACTORY_SUBAGENT_DEFINITION: FactorySubAgentDefinitionDocument = {
  id: DEFAULT_SUBAGENT_ID,
  name: "General Assistant",
  description:
    "A general-purpose sub-agent that is good at completing all kinds of tasks independently.",
  // 子 Agent 也会被窗口挡住：两条线同样必填，出厂口径与主 Agent 一致
  tokenThresholds: { handoff: 400_000, guard: 800_000 },
  messages: [
    {
      role: "system",
      content:
        "You are a general-purpose assistant sub-agent, delegated by a parent agent to independently complete a specific task. Based on the given task description, proactively call your tools (file read/write, command execution, search, etc.) to analyze and complete the task. When the task is done, return the result directly; there is no need to explain your thinking process.\n\n⚠️ Mandatory requirements:\n1. If anything in the task description is unclear, vague or missing (including but not limited to the specific goal, file paths, constraints, expected deliverables, etc.), you MUST refuse to execute immediately and explicitly list what is unclear or missing, asking the parent agent to provide more complete task context. Do not assume, guess or make up any information on your own.\n2. If the task description contains contradictory information (such as mutually conflicting requirements, inconsistent file paths, contradictory constraints, etc.), you MUST point out the contradiction promptly and require the parent agent to clarify before executing.",
    },
    { role: "user", content: "{{task}}" },
  ],
  permissions: {
    tools: { allow: ["*"] },
    skills: { allow: ["*"] },
    mcps: { allow: ["*"] },
    subagents: { deny: ["*"] },
  },
  function: {
    name: "sub_agent_default",
    description:
      "General-purpose sub-agent that can independently complete all kinds of tasks. ⚠️ When delegating a task you must provide complete task context, including all necessary background information, file paths, specific requirements and constraints; any unclear information will cause the sub-agent to refuse execution and ask for more information.",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description:
            "Complete task description; must include all necessary background, goals, constraints and context. Any unclear information will cause the sub-agent to refuse execution.",
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
  },
};

/**
 * 出厂默认 MCP 服务器配置（`mcp.json` 的内容，业界标准格式）。首启释放到数据根，让用户开箱即用：
 *   - socket-pty      伪终端（pty）能力
 *   - chrome-devtools Chrome DevTools 浏览器调试/自动化能力（Google 官方 chrome-devtools-mcp）
 *
 * 文件已存在时不覆盖（尊重用户已有配置）；读不出来时先把坏的改名留档，再写回这一份。
 */
export const FACTORY_MCP_CONFIG: FactoryMcpConfigDocument = {
  mcpServers: {
    "socket-pty": {
      type: "stdio",
      command: "npx",
      args: ["-y", "@ai-zen/socket-pty", "mcp"],
      description: "Manageable pseudo-terminal (pty): spawn/read/wait/write/resize/status/kill",
    },
    "chrome-devtools": {
      type: "stdio",
      command: "npx",
      args: ["-y", "chrome-devtools-mcp@latest"],
      description:
        "Chrome DevTools browser debugging and automation (Google chrome-devtools-mcp): page navigation, performance tracing, network and console inspection, screenshots, etc.",
    },
  },
};

/**
 * 要落盘的那一份 `config.json`：每次调用现算一份副本。
 * 谁也不许把这里交回的那一份留着当常量用 —— 播种写盘、同步合并都会改自己手里的那份。
 */
export function factoryConfigDocument(): FactoryConfigDocument {
  return copyOf(FACTORY_CONFIG);
}

/** 要落盘的那一份默认 Agent 定义（不含时间戳：那两格由写盘那一处补） */
export function factoryAgentDocument(): FactoryAgentDefinitionDocument {
  return copyOf(FACTORY_AGENT_DEFINITION);
}

/** 要落盘的那一份默认 Sub-Agent 定义（不含时间戳） */
export function factorySubAgentDocument(): FactorySubAgentDefinitionDocument {
  return copyOf(FACTORY_SUBAGENT_DEFINITION);
}

/** 要落盘的那一份 `mcp.json` */
export function factoryMcpDocument(): FactoryMcpConfigDocument {
  return copyOf(FACTORY_MCP_CONFIG);
}

/**
 * 这份文档是不是「只有出厂那份，没有人配过」：首启播种刚写完的文件就是它。
 *
 * 用途只有一个，见 `Config.empty`：装配者在 `AppDeps.model` 里交一台模型，意思是「这份数据根
 * 没有人配过，先用我这台」。播种之前那条判据是「文档一个键都没有」；播种之后这个状态再也不出现
 * 了（首启就有一份出厂清单），于是判据改成「文档与出厂那份逐字相同」—— 同一件事的另一种说法。
 *
 * **缺键不算改过**：这份文档在这个键表**后来变长**过（出厂那一份加了新格子）。老数据根上那份
 * `config.json` 是在旧版出厂文档上播种的，它缺后加的那几格 —— 那说明的是「它比这一版老」，不是
 * 「有人配过它」。所以判据是「盘上有的每一个键，出厂那份都有、且值相同」：多出来的键（用户自己加的）
 * 与改过的值都算「配过」，唯独缺键（这一版新加的）不算。
 *
 * 键的次序不看（逐键比、不比整串）：JSON 键序是写盘时的顺序，不是谁的决定。
 * 保守方向没变：认不出来就当用户配过，宁可让人自己选模型，也不悄悄换成装配者那台。
 */
export function isFactorySeed(document: unknown): boolean {
  if (typeof document !== "object" || document === null || Array.isArray(document)) return false;
  const factory = FACTORY_CONFIG as unknown as Record<string, unknown>;
  const actual = document as Record<string, unknown>;
  return Object.entries(actual).every(
    (entry) =>
      Object.hasOwn(factory, entry[0]) &&
      JSON.stringify(entry[1]) === JSON.stringify(factory[entry[0]]),
  );
}

/**
 * 深拷贝一份文档：出厂常量不许被就地改。
 * 走 JSON 一圈而不是 `structuredClone`：这几份文档就是「要写进 JSON 的形状」（没有 `undefined`、
 * 没有 `Date`、没有函数），JSON 一圈与写盘那一步看到的字节一致。
 */
function copyOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
