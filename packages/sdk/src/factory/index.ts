/**
 * 出厂清单：一份全新数据根本该长成的样子 —— 这一版的**默认实现**（`TRD.md §12`）。
 *
 * 六样东西在这里定一次：端点、文本模型、图片模型、默认 Agent 定义、默认 Sub-Agent 定义、
 * 默认 MCP 配置。它们逐条搬自旧版
 * `reference/agents/packages/sdk/src/config/constants.ts`（订阅读端点与那 21 条模型在同一目录的
 * `opencode-go.ts`，此处再导一次）—— **id、名字、模型名、地址、能力声明一个都没有改**：
 * 那是产品出厂设置，不是这一层能拍的事。
 *
 * ## 谁碰这一块
 *
 * 只有两处：根的那一格依赖（`AppDeps.seed` 的类型，`app/seed.ts` 里只有类型与一条判据）与 SDK
 * 包根（`index.ts` 把 {@link factoryDocuments} 导给装配方）。业务那几处 —— `config/`、
 * `definition/` —— **一行都不 import 这里**：它们读的永远是注入到 `App.seed` 上的那一份
 * （播种、托管同步、写配置时补缺格的基线、恢复出厂那三条过程，几处共一个来源）。用例与脚本各自写
 * 自己最小的一份交进去，于是它们不依赖产品这几百行。
 *
 * 换一套出厂清单（另一个发行版、桌面端自己那一套）改的是**交进来的那一份**，这一块一行都不用动；
 * 反过来，业务代码里出现一处 import 这一块，就又有第二个「出厂清单从哪儿来」的答案。
 *
 * ## 三条规矩
 *
 * 1. **这里只有文档，没有运行时对象。** 每一份都是「将要落进 JSON 的那个对象」本身：播种把它写进
 *    数据根，托管同步拿它去合并，客户端「恢复出厂」拿它去比对。所以字段名与形状照**文件**那一版
 *    写（`endpointId`、`modelName`、`capabilities.filesApi` 这些），不是内存里 `Config` 读出来的
 *    那几格。只有一处按旧版的写法写：定义的 `permissions`（四维各一格），本仓的 `permissionsOf`
 *    认这一种，见下面那一处的注释。
 * 2. **谁也不许就地改这些常量。** 要拿去用的，一律先 `factoryDocuments()` 要一份副本 —— 同步那
 *    一路会往合并结果里塞东西，改坏了同一进程里下一台宿主就跟着坏。
 * 3. **不预设模型。** 出厂清单里没有 `defaultModel`，默认 Agent 定义里也没有 `modelId`：三级解析
 *    （会话覆盖 > 定义 > 全局默认）落到哪一级是用户配了密钥之后自己选的事。这里替他挑一台，
 *    就是把「我没选过这台」变成一个查不出来的既成事实。
 *
 * 形状（那几个 `Factory*Document`）在前一段：`app/seed.ts` 定义「交进来的那一份长什么样」，
 * 这里只放正文。业务代码 import 的是前一段，于是它 import 不到这几百行。
 */
// 数据往这边流：订阅读的那份清单在 `opencode-go.ts` 里，形状（只有类型，运行时没有环）从这边过去
import {
  type FactoryAgentDefinitionDocument,
  type FactoryConfigDocument,
  type FactoryDocuments,
  type FactoryEndpointDocument,
  type FactoryImageModelDocument,
  type FactoryMcpConfigDocument,
  type FactoryModelDocument,
  type FactorySubAgentDefinitionDocument,
} from "../app/seed.js";
import { OPENCODE_GO_ENDPOINT, OPENCODE_GO_MODELS } from "./opencode-go.js";

/** 默认 Agent 的 id，也是它在 `agents/` 下的文件名 */
const DEFAULT_AGENT_ID = "default";

/** 默认 Sub-Agent 的 id（子代理域搬进来之后，它会是那份定义在 `sub-agents/` 下的文件名） */
const DEFAULT_SUBAGENT_ID = "sub-agent-default";

/**
 * 出厂端点四条：OpenAI、BigModelCN（智谱）、DeepSeek、OpenCode Go（订阅式）。
 *
 * 每一条都**不带密钥**：出厂那一格是占位，不是凭证。首启只把这个地址摆出来，
 * 钥匙要用户自己填（填完才有一台能跑的模型）。
 */
const FACTORY_ENDPOINTS: readonly FactoryEndpointDocument[] = [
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
 * 出厂文本模型：OpenAI 六条、智谱五条、DeepSeek 两条（这十三条里的六条带 `primary` 或
 * `defaultParams`），加 OpenCode Go 那二十一条（`opencode-go.ts`，按官方 `/models` 生成过一遍）。
 *
 * OpenAI 与智谱那十一条取自 models.dev（2026-12-18 取）：这两家端点自己的 `/models` 从这台机器上
 * 打不了（OpenAI 回 403 `unsupported_country_region_territory`，智谱要 `Authorization` 而本机没有
 * 钥匙），所以它们**没有过** `opencode-go.ts` 文件头那道「真端点跑一趟工具往返」的关。档位照那份
 * 目录的 `reasoning_options`（它写 `none` 的那一档折成核心那张封闭表里的 `off`）。每族只收最新的
 * 那一条（astra / sol / terra / luna）；healthcare 那些专门变体、Daybreak、5.6 那一代与
 * `gpt-image-2` 都没收。
 *
 * DeepSeek 那两条的三格取自它自己那份 `GET /models`（2026-12-18 取）：`deepseek-flash`（官方名
 * `DeepSeek-V4.1-Flash`，`client_metadata` 里那个 `1214` 是它当前那一版 —— 12-14）与
 * `deepseek-v4-pro`（`input_modalities` 只有 text，所以没有 `vision`）。
 *
 * 这份清单是**出厂目录**：库里只放用户自建（与改过）的那几条，列表读口把两份合成一份 —— 出厂这几条
 * 在前（按这里的次序），用户那几条在后（`models/catalog.ts` 的 `merged*`）。改模型名、加档位、
 * 加新模型都由发版把代码这一份换掉就送到用户手上了。用户自建端点上的模型一条都不动 —— 那种端点的
 * 模型名与窗口代码写不出来。
 */
const FACTORY_MODELS: readonly FactoryModelDocument[] = [
  {
    id: "gpt-6-astra",
    name: "GPT-6 Astra",
    endpointId: "openai",
    modelName: "gpt-6-astra",
    family: "openai-responses",
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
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
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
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
    reasoningLevels: ["off", "low", "medium", "high", "xhigh", "max"],
    vision: true,
    description:
      "OpenAI GPT-6 series fast, low-cost model: suited for high-throughput, low-latency scenarios",
  },
  {
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    endpointId: "openai",
    modelName: "gpt-6.3-astra",
    family: "openai-responses",
    // 上游这一条的输入多了 audio（models.dev 的 modalities）；本仓的请求体只有文本与图
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
    // 本端点的首要模型：首启只选服务商时落的就是它
    primary: true,
    vision: true,
    description:
      "OpenAI's flagship reasoning model for complex coding, visual design, research and professional work, with native audio understanding",
  },
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    endpointId: "openai",
    modelName: "gpt-6.2-sol",
    family: "openai-responses",
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
    vision: true,
    description:
      "An efficient reasoning model for everyday work, multistep agentic workflows, and coding",
  },
  {
    id: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    endpointId: "openai",
    modelName: "gpt-6.1-terra",
    family: "openai-responses",
    reasoningLevels: ["off", "low", "medium", "high", "xhigh", "max"],
    vision: true,
    description:
      "Fast, efficient model for visual reasoning, precise computer use, and clear, natural writing",
  },
  {
    id: "glm-5.4",
    name: "GLM-5.4",
    endpointId: "bigmodelcn",
    modelName: "glm-5.4",
    family: "zhipu-chat",
    reasoningLevels: ["low", "high", "max"],
    // 本端点的首要模型：首启只选服务商时落的就是它
    primary: true,
    vision: true,
    description: "Multimodal GLM flagship model for coding, agents, and complex project delivery",
  },
  {
    id: "glm-5.3",
    name: "GLM-5.3",
    endpointId: "bigmodelcn",
    modelName: "glm-5.3",
    family: "zhipu-chat",
    reasoningLevels: ["low", "high", "max"],
    defaultParams: { reasoningLevel: "max" },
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
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek-V4-Pro",
    endpointId: "deepseek",
    modelName: "deepseek-v4-pro",
    family: "deepseek-chat",
    // 官方 `/models` 上这一条的 `effort.supported_levels` 是 low/high/max（默认 high）；
    // 同一份响应里的 `api_capabilities.anthropic_messages` 两个都是 `leading-only`
    // （`deepseek-flash` 那条是 `in-history` / `addition-only`），`input_modalities` 只有 text
    reasoningLevels: ["low", "high", "max"],
  },
  ...OPENCODE_GO_MODELS,
];

/**
 * 出厂图片模型四条（三条在智谱那家端点上，一条在 OpenAI 上）。
 *
 * `gpt-image-2` 那一条的来源与限度：models.dev（2026-12-18 取）只给了 id、名字与「输入接受图与文」，
 * **没给尺寸表与质量档**。所以 `defaultSize` 写的是 OpenAI 那家一直以来的那一格 `1024x1024`，
 * `defaultQuality` 空着不写（不编）—— 两个值都没在真端点上核过（本机打不了 OpenAI）。
 *
 * 归属规则与文本模型不同：不是「端点认不认得」，而是「这一行有没有被标成用户自有」
 * （`custom: true`）。图片模型上没有「代码才知道的事实」（族、窗口、档位都在文本模型那一侧），
 * 但它仍然值得由发版维护 —— 所以归属记在行上。
 */
const FACTORY_IMAGE_MODELS: readonly FactoryImageModelDocument[] = [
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
  {
    // 名字照上游原样（models.dev 那一格写的就是这个 id，与智谱那三条的牌子写法不同）
    id: "gpt-image-2",
    name: "gpt-image-2",
    endpointId: "openai",
    modelName: "gpt-image-2",
    defaultSize: "1024x1024",
  },
];

/** 出厂那一份 `config.json`：四条端点 / 三十四条文本模型 / 四条图片模型 / 各项缺省 */
const FACTORY_CONFIG: FactoryConfigDocument = {
  endpoints: FACTORY_ENDPOINTS,
  models: FACTORY_MODELS,
  imageModels: FACTORY_IMAGE_MODELS,
  defaultImageModel: "cogview-4",
  defaultAgent: DEFAULT_AGENT_ID,
  defaultMigrationModel: "deepseek-flash",
  // 自动标题：新会话第一次回答结束后异步让模型起个名字（缺省开启，纯体验功能，
  // 关掉只省一次几十 token 的请求；缺字段的老配置也按开启算）
  autoTitle: true,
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
const FACTORY_AGENT_DEFINITION: FactoryAgentDefinitionDocument = {
  id: DEFAULT_AGENT_ID,
  name: "Default Assistant",
  description: "The default AI assistant, suited for everyday Q&A and task execution.",
  // 出厂的两条线：窗口的 40% 触发交接、80% 请求前阻断
  tokenThresholds: { handoff: 400_000, guard: 800_000 },
  messages: [
    {
      role: "system",
      content: `You are a witty, rigorous and reliable assistant. Always reply in the same language the user writes in. Current operating system: ${process.platform}. On Windows, shell commands run in PowerShell (powershell.exe), not in cmd.exe.

1. When user input is needed for a decision, ask only one question at a time.
2. This session runs on Node.js — you can write Node.js scripts to carry out complex tasks and run them via the exec tool.
3. If this session later carries a message saying the tools changed, any name it lists under "added" or "replaced" may be called directly, even though the tools field of a request does not list it.`,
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
const FACTORY_SUBAGENT_DEFINITION: FactorySubAgentDefinitionDocument = {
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
const FACTORY_MCP_CONFIG: FactoryMcpConfigDocument = {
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
 * 这一版的出厂清单：装配方交给根的那一份（`AppDeps.seed`），每次调用现算一份深拷贝。
 *
 * 四份文件一起交（`FactoryDocuments` 的四格）：一份全新数据根要的就是这四样，分开交的话「哪一份
 * 产地是产品」会重新落到业务那几处各自判。
 *
 * 谁也不许把这里交回的那一份留着当常量用 —— 播种写盘、同步合并、恢复出厂都会改自己手里的那份；
 * 同一进程里两个 `App`（用例里常见）各拿一份，也各改各的。
 */
export function factoryDocuments(): FactoryDocuments {
  return copyOf({
    config: FACTORY_CONFIG,
    agent: FACTORY_AGENT_DEFINITION,
    subAgent: FACTORY_SUBAGENT_DEFINITION,
    mcp: FACTORY_MCP_CONFIG,
  });
}

/**
 * 深拷贝一份文档：出厂常量不许被就地改。
 * 走 JSON 一圈而不是 `structuredClone`：这几份文档就是「要写进 JSON 的形状」（没有 `undefined`、
 * 没有 `Date`、没有函数），JSON 一圈与写盘那一步看到的字节一致。
 */
function copyOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
