/**
 * OpenCode Go 这个端点与它的模型清单。
 *
 * 单独一个文件、不并进同目录的 `index.ts`，理由与旧版同一处：那边放的是手写维护的少量模型与注释，
 * 这里是按官方 `/models` 生成的数据，混在一起会把前者淹掉。
 *
 * ## 它属于出厂清单，不是「可选目录」
 *
 * 这二十一条与端点都是出厂 `config.json` 那两份表（`FACTORY_CONFIG.models` / `.endpoints`）的一部分
 * （在同目录 `index.ts` 里用 `...OPENCODE_GO_MODELS` / `OPENCODE_GO_ENDPOINT` 展开进去），所以它们与其余出厂模型同一条
 * 命运：指向这个端点的模型由发版托管，用户那条同 id 的旧行每启动一次就被换成这里的最新定义。
 * 没有「另一份可选清单」这一层 —— 出厂清单只有一份。
 *
 * ## 只收对话模型，而且只收「当前这套请求形状能跑通」的那些
 *
 * 清单是 `GET /inference/go/v1/models` 的产物（2026-12-18 重取，37 条）。这里只留 21 条：
 *
 * - `type` 不是 `chat` 的 7 条（4 条 `decision`、3 条 `embedding`）不收 —— 本仓的模型表里没有
 *   `type` 这一格，收进来只会被当成聊天模型选；
 * - 混元 2 条（`hy4`、`hy4-flash`）与 mimo 2 条（`mimo-v2.6-flash`、`mimo-v2.6-pro`）不收；
 * - `gemini-4-argon` 不收：它拒绝 `strict` 本身（原话是 google 不能保证 OpenAI 严格模式的语义），
 *   与工具定义写得合不合规无关；
 * - 环境门槛的 4 条不收：`beam-contributor`、`muse-ember-1.1`、`subq-savant-1.4-free` 的
 *   `go.limited_regions` 是 `true`（带这个标记的上一批 —— `muse-spark-1.2/1.3-contributor`、
 *   `beam-free` —— 实测在部分地区直接 403），`iceman-contributor-free` 的 `go.training` 是
 *   `true`：要求先在控制台打开「允许在请求数据上训练」的开关，否则 400。
 *
 * 与上一版（2026-11-24）相比，这一次重取有四处动静：上游**新增** `glm-5.4`、`minimax-m4`、
 * `deepseek-v4.1-flash-fast` 三条（都收了）；`deepseek-v4.1-flash` 换成了 12-14 那一版
 * （名字里的 1017 → 1214）；上游**已经没有** `kimi-k2.7-code` 了（这里跟着删掉）；
 * `step-5-preview` 转正成 `step-5`（同一家、同一个窗口，发了正式名）。
 *
 * 判断标准只有一条：拿真的 SDK、真的内置工具集打真端点，能完整跑通工具往返的才收。所以这份清单
 * 是实测结果，不是把 `/models` 抄一遍 —— 收录与版本升级都该照那条标准重跑一遍。
 *
 * ## 逐字段的来源（都是那一份响应里现成的，没有一处凭印象填）
 *
 * - `id`：`opencode-go:` 前缀加官方 id。模型 id 是全局唯一的那把钥匙，而这一家有三条模型与出厂
 *   其余端点同名（智谱的 `glm-5.3` / `glm-5.3-flash`、OpenAI 的 `gpt-6-luna`），不前缀就会选到
 *   别家的那条；
 * - `modelName`：官方 id，原样发给端点；
 * - `name`：官方 `name`；
 * - `contextWindow`：官方 `limit.context`（真实窗口）；
 * - `maxOutputTokens`：官方 `limit.output`；
 * - `vision`：`modalities.input` 里有没有 `image/*`；
 * - `description`：官方 `description`。
 *
 * 两条阈值线不在模型上：一个是「什么时候该交接」的产品取值，一个是「什么时候不许再发」，
 * 它们落在助手定义那份文件里（`agents/<id>.json` 的 `tokenThresholds`，认领它的两颗模块读那一格，
 * `TRD.md` §4.2）。
 *
 * ## 思考档位
 *
 * 档位集合抄自这份响应里的 `capabilities.reasoning.effort`（与 models.dev 上的那份是同一个来源，
 * OpenCode 自己的目录就按它生成可选项），请求侧统一写 `reasoning_effort`。几条没挂档位的，理由写在
 * 对应那一行旁边。
 *
 * 更新方式：重新打一次 `/models`，按上面几条重算，并且把「能不能跑通」那一关重过一遍。
 */
import type { FactoryEndpointDocument, FactoryModelDocument } from "../app/seed.js";

/** 端点的 id：模型表里每一行的 `endpointId` 都指它 */
export const OPENCODE_GO_ID = "opencode-go";

/**
 * 端点本身。
 *
 * `providerSessionHeader` 是硬要求，不是可选项：不带那个头，这个服务方直接回
 * `400 MissingSessionID`（实测过）。写在这里而不是让用户自己填 `headers`，因为它是这家端点的
 * 恒定事实，不该成为每个用户的配置作业。
 */
export const OPENCODE_GO_ENDPOINT: FactoryEndpointDocument = {
  id: OPENCODE_GO_ID,
  name: "OpenCode Go",
  apiKey: "",
  baseUrl: "https://opencode.ai/inference/go/v1",
  description:
    "OpenCode Go subscription endpoint (OpenAI-compatible; requires an API key from OpenCode)",
  providerSessionHeader: "x-opencode-session",
};

/** 21 条对话模型（清单 37 条里能用的那些，见文件头） */
export const OPENCODE_GO_MODELS: readonly FactoryModelDocument[] = [
  {
    id: "opencode-go:deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash 1214",
    endpointId: OPENCODE_GO_ID,
    modelName: "deepseek-v4.1-flash",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "high", "max"],
    // 本端点的首要模型：首启只选服务商时落的就是它
    primary: true,
    contextWindow: 1000000,
    maxOutputTokens: 384000,
    vision: true,
    description:
      "December 14 update of DeepSeek V4.1 Flash with improved long-horizon agentic tasks, computer use, and project building",
  },
  {
    id: "opencode-go:deepseek-v4.1-flash-fast",
    name: "DeepSeek V4.1 Flash 1214 Fast",
    endpointId: OPENCODE_GO_ID,
    modelName: "deepseek-v4.1-flash-fast",
    family: "opencode-go-chat",
    // 上游这一条写了 `toggle: true`（思考可关），`deepseek-v4.1-flash` 那条没有这个标记 ——
    // 档位表照样只抄 `effort` 那三格，没给「关」自己编一个取值
    reasoningLevels: ["low", "high", "max"],
    contextWindow: 1000000,
    maxOutputTokens: 384000,
    vision: true,
    description:
      "December 14 update of DeepSeek V4.1 Flash with improved long-horizon agentic tasks, computer use, and project building",
  },
  {
    id: "opencode-go:deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    endpointId: OPENCODE_GO_ID,
    modelName: "deepseek-v4-pro",
    family: "opencode-go-chat",
    reasoningLevels: ["high", "max"],
    contextWindow: 1000000,
    maxOutputTokens: 384000,
    description: "Flagship DeepSeek model for coding, reasoning, and agentic work",
  },
  {
    id: "opencode-go:glm-5.3",
    name: "GLM-5.3",
    endpointId: OPENCODE_GO_ID,
    modelName: "glm-5.3",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "high", "max"],
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    description: "Flagship GLM model for long-horizon coding, agents, and complex project delivery",
  },
  {
    id: "opencode-go:glm-5.4",
    name: "GLM-5.4",
    endpointId: OPENCODE_GO_ID,
    modelName: "glm-5.4",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "high", "max"],
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    vision: true,
    description: "Multimodal GLM flagship model for coding, agents, and complex project delivery",
  },
  {
    id: "opencode-go:glm-5.3-flash",
    name: "GLM-5.3-Flash",
    endpointId: OPENCODE_GO_ID,
    modelName: "glm-5.3-flash",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "high", "max"],
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    vision: true,
    description: "Native multimodal GLM model for efficient coding and long-horizon agent tasks",
  },
  {
    id: "opencode-go:grok-4.7",
    name: "Grok 4.7",
    endpointId: OPENCODE_GO_ID,
    modelName: "grok-4.7",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "medium", "high", "xhigh"],
    contextWindow: 500000,
    maxOutputTokens: 500000,
    vision: true,
    description:
      "xAI's frontier model for long-running agents, coding, knowledge work, and visual projects",
  },
  {
    id: "opencode-go:kimi-k3",
    name: "Kimi K3",
    endpointId: OPENCODE_GO_ID,
    modelName: "kimi-k3",
    family: "opencode-go-chat",
    reasoningLevels: ["max"],
    contextWindow: 1048576,
    maxOutputTokens: 1048576,
    vision: true,
    description:
      "Multimodal Kimi model with 1M context and always-on thinking for long-horizon agent work",
  },
  {
    id: "opencode-go:kimi-k3.1-pro",
    name: "Kimi K3.1 Pro",
    endpointId: OPENCODE_GO_ID,
    modelName: "kimi-k3.1-pro",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "high", "max"],
    contextWindow: 1048576,
    maxOutputTokens: 1048576,
    vision: true,
    description:
      "Multimodal Kimi model with a 1M-token context window and always-on reasoning, for coding, 3D creation and financial research",
  },
  {
    id: "opencode-go:minimax-m3",
    name: "MiniMax-M3",
    endpointId: OPENCODE_GO_ID,
    modelName: "minimax-m3",
    family: "opencode-go-chat",
    // 上游这一条只有 `toggle`（思考可关），没有 `effort` 那几格 —— 档位表因此是空的
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    vision: true,
    description: "MiniMax multimodal coding model for long-context reasoning and agent tasks",
  },
  {
    id: "opencode-go:minimax-m3.1-flash",
    name: "MiniMax M3.1 Flash",
    endpointId: OPENCODE_GO_ID,
    modelName: "minimax-m3.1-flash",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
    contextWindow: 1000000,
    maxOutputTokens: 524288,
    vision: true,
    description:
      "Frontier multimodal coding model with 1M context window and tunable thinking depth",
  },
  {
    id: "opencode-go:minimax-m4",
    name: "MiniMax M4",
    endpointId: OPENCODE_GO_ID,
    modelName: "minimax-m4",
    family: "opencode-go-chat",
    // 这一条网关也开 `/messages`；`recommended_api` 是 `chat-completions`，所以走 chat 面
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
    contextWindow: 1000000,
    maxOutputTokens: 262144,
    vision: true,
    description:
      "MiniMax flagship natively multimodal model for long-horizon coding and agentic tasks",
  },
  {
    id: "opencode-go:qwen3.7-plus",
    name: "Qwen3.7 Plus",
    endpointId: OPENCODE_GO_ID,
    modelName: "qwen3.7-plus",
    family: "opencode-go-chat",
    // 同上：只有 `toggle` 与一个 `budget`，没有 `effort` 那几格 —— 档位表是空的
    contextWindow: 1000000,
    maxOutputTokens: 65536,
    vision: true,
    description: "Multimodal reasoning model for visual analysis, planning, and tool use",
  },
  {
    id: "opencode-go:qwen3.8-flash",
    name: "Qwen3.8 Flash",
    endpointId: OPENCODE_GO_ID,
    modelName: "qwen3.8-flash",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "medium", "xhigh"],
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    vision: true,
    description: "Qwen vision-language model for visual reasoning, documents, and agent tasks",
  },
  {
    id: "opencode-go:qwen3.8-max",
    name: "Qwen3.8 Max",
    endpointId: OPENCODE_GO_ID,
    modelName: "qwen3.8-max",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "medium", "xhigh"],
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    vision: true,
    description:
      "2.4-trillion-parameter multimodal flagship for coding, professional work, and long-horizon agentic workflows",
  },
  {
    id: "opencode-go:qwen4-max",
    name: "Qwen4 Max",
    endpointId: OPENCODE_GO_ID,
    modelName: "qwen4-max",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "high", "xhigh"],
    contextWindow: 1000000,
    maxOutputTokens: 262144,
    vision: true,
    description:
      "Flagship multimodal model for coding, office productivity, frontend design, and complex agentic tasks",
  },
  {
    id: "opencode-go:longcat-2.5",
    name: "LongCat-2.5",
    endpointId: OPENCODE_GO_ID,
    modelName: "longcat-2.5",
    family: "opencode-go-chat",
    // 同上：只有 `toggle`，没有 `effort` 那几格 —— 档位表是空的
    contextWindow: 1000000,
    maxOutputTokens: 262144,
    vision: true,
    description:
      "Meituan's multimodal reasoning model for long-horizon coding and agent tasks, with visual understanding and a 1M-token context window",
  },
  {
    id: "opencode-go:step-5",
    name: "Step 5",
    endpointId: OPENCODE_GO_ID,
    modelName: "step-5",
    family: "opencode-go-chat",
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
    contextWindow: 1000000,
    maxOutputTokens: 65536,
    vision: true,
    description:
      "StepFun's flagship model for agentic work, coding and professional tasks, with native text, image and video input and a 1M-token context window",
  },
  {
    id: "opencode-go:gpt-5.6-luna",
    name: "GPT-5.6 Luna",
    endpointId: OPENCODE_GO_ID,
    modelName: "gpt-5.6-luna",
    family: "opencode-go-responses",
    reasoningLevels: ["off", "low", "medium", "high", "xhigh", "max"],
    contextWindow: 1050000,
    maxOutputTokens: 128000,
    vision: true,
    // 这一条在本端点走 responses 面。不点明要摘要，回包里只有 `reasoning.encrypted`，客户端
    // 拿不到明文思考；`provider_options` 是网关自己给出的作用域写法，域名是 `openai-responses`。
    description: "Cost-efficient GPT-5.6 model for fast, high-volume workloads",
  },
  {
    id: "opencode-go:gpt-6-luna",
    name: "GPT-6 Luna",
    endpointId: OPENCODE_GO_ID,
    modelName: "gpt-6-luna",
    family: "opencode-go-responses",
    reasoningLevels: ["off", "low", "medium", "high", "xhigh", "max"],
    contextWindow: 1050000,
    maxOutputTokens: 128000,
    vision: true,
    // 同上：不带这一格时思考照跑（usage 里有 reasoning_tokens），但流里只有加密块。
    description: "OpenAI's most efficient model for focused, high-volume tasks",
  },
  {
    id: "opencode-go:claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    endpointId: OPENCODE_GO_ID,
    modelName: "claude-haiku-5-5",
    // 这一条走 messages 面：同一个网关也开 `/messages`，那一面上的思考块带签名（可原样回传），
    // 而 chat 面只给一行明文
    family: "anthropic-messages",
    reasoningLevels: ["off", "low", "medium", "high", "xhigh", "max"],
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    vision: true,
    description:
      "Fast Claude model for responsive assistance, classification, and lightweight agents",
  },
];
