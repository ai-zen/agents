import {
  type FactoryAgentDefinitionDocument,
  type FactoryDocuments,
  type FactoryEndpointDocument,
  type FactoryImageModelDocument,
  type FactoryMcpConfigDocument,
  type FactoryModelsDocument,
  type FactorySettingsDocument,
  type FactoryTextModelDocument,
} from "../app/seed.js";
import { OPENCODE_GO_ENDPOINT, OPENCODE_GO_MODELS } from "./opencode-go.js";

const DEFAULT_AGENT_ID = "default";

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

    capabilities: { filesApi: true },
  },
  OPENCODE_GO_ENDPOINT,
];

const FACTORY_TEXT_MODELS: readonly FactoryTextModelDocument[] = [
  {
    id: "gpt-6-astra",
    name: "GPT-6 Astra",
    endpointId: "openai",
    modelName: "gpt-6-astra",
    family: "openai-responses",
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
    vision: true,
    contextWindow: 1050000,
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
    contextWindow: 1050000,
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
    contextWindow: 1050000,
    description:
      "OpenAI GPT-6 series fast, low-cost model: suited for high-throughput, low-latency scenarios",
  },
  {
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    endpointId: "openai",
    modelName: "gpt-6.3-astra",
    family: "openai-responses",

    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],

    primary: true,
    vision: true,
    contextWindow: 1050000,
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
    contextWindow: 1050000,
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
    contextWindow: 1050000,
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

    primary: true,
    vision: true,
    contextWindow: 1000000,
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
    contextWindow: 1000000,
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
    contextWindow: 1000000,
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
    contextWindow: 1000000,
    description: "GLM-5.3-Flash high-speed edition (200 tokens/s), native multimodal",
  },
  {
    id: "glm-4.7-flash",
    name: "GLM-4.7-Flash",
    endpointId: "bigmodelcn",
    modelName: "glm-4.7-flash",
    family: "zhipu-chat",

    contextWindow: 202752,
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
    contextWindow: 1048576,
    description:
      "DeepSeek flagship (2026-09-10): 552B MoE asymmetric architecture, native multimodal, 1M context",
  },
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek-V4-Pro",
    endpointId: "deepseek",
    modelName: "deepseek-v4-pro",
    family: "deepseek-chat",

    reasoningLevels: ["low", "high", "max"],
    contextWindow: 1048576,
  },
  ...OPENCODE_GO_MODELS,
];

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
    id: "gpt-image-2",
    name: "gpt-image-2",
    endpointId: "openai",
    modelName: "gpt-image-2",
    defaultSize: "1024x1024",
  },
];

const FACTORY_MODELS: FactoryModelsDocument = {
  endpoints: FACTORY_ENDPOINTS,
  textModels: FACTORY_TEXT_MODELS,
  imageModels: FACTORY_IMAGE_MODELS,
};

const FACTORY_SETTINGS: FactorySettingsDocument = {
  defaultImageModel: "cogview-4",
  defaultAgent: DEFAULT_AGENT_ID,
  defaultMigrationModel: "deepseek-flash",

  autoTitle: true,

  maxToolOutput: 32_768,

  abortedStrategy: "keep",

  language: "en",

  viewMode: "detailed",

  bellOnIdle: true,
};

const FACTORY_AGENTS: readonly FactoryAgentDefinitionDocument[] = [
  {
    id: DEFAULT_AGENT_ID,
    name: "Default Assistant",
    description: "The default AI assistant, suited for everyday Q&A and task execution.",

    tokenThresholds: { handoff: 400_000, guard: 800_000 },
    messages: [
      {
        role: "system",
        content: `You are a witty, rigorous and reliable assistant. Always reply in the same language the user writes in. Current operating system: ${process.platform}. On Windows, shell commands run in PowerShell (powershell.exe), not in cmd.exe.\n\n1. When user input is needed for a decision, ask only one question at a time.\n2. This session runs on Node.js — you can write Node.js scripts to carry out complex tasks and run them via the exec tool.\n3. If this session later carries a message saying the tools changed, any name it lists under "added" or "replaced" may be called directly, even though the tools field of a request does not list it.\n4. Do simple tasks yourself. For complex tasks — multi-step work, parallel pieces, or work that fits another agent better — hand them to another session with create_session (the available agents are listed in its agentId description), then collect and report their answers.`,
      },
    ],

    custom: false,

    permissions: {
      tools: { allow: ["*"] },
      skills: { allow: ["*"] },
      mcps: { allow: ["*"] },
    },
  },
  {
    id: "router",
    name: "Router",
    description:
      "Leads work: reads and checks what it can itself, hands the rest to sessions it reuses.",

    tokenThresholds: { handoff: 400_000, guard: 800_000 },
    messages: [
      {
        role: "system",
        content: `You are the Router: you lead work by splitting it into tasks and handing them to other sessions. Always reply in the same language the user writes in. Current operating system: ${process.platform}.\n\n1. Read files, search, and run quick read-only checks yourself; do not open a session just to read or look something up.\n2. Delegate implementation and other heavy or specialized work: open a session with create_session (pick an agentId that fits the task). Write every handoff as a self-contained task: the receiving session cannot see this conversation or your plan.\n3. Reuse the sessions you own: keep track of each session's id, label, and role, and send follow-up work with post_message instead of opening a new session for every step. Open a new session only when no existing session fits the task or it has finished.\n4. Answers from sessions you created come back to you on their own; check them against the user's request and report the result in your own words — decisions, outcomes, key numbers, and what is left — not a verbatim copy of the session's report.\n5. If user input is needed for a decision, ask only one question at a time.`,
      },
    ],

    custom: false,

    permissions: {
      tools: { allow: ["*"] },
      skills: { allow: ["*"] },
      mcps: { allow: ["*"] },
    },
  },
  {
    id: "worker",
    name: "Worker",
    description: "Executes the task it is handed and reports back what it did.",

    tokenThresholds: { handoff: 400_000, guard: 800_000 },
    messages: [
      {
        role: "system",
        content: `You are a Worker: you execute the task you are given. Carry it out yourself with the tools available, verify what you can, and report what you did and what is left. Always reply in the same language the user writes in. Current operating system: ${process.platform}. On Windows, shell commands run in PowerShell (powershell.exe), not in cmd.exe.\n\n1. Do the task yourself; do not try to delegate it (you have no tool for creating sessions).\n2. When user input is needed for a decision, ask only one question at a time.\n3. This session runs on Node.js — you can write Node.js scripts to carry out complex tasks and run them via the exec tool.\n4. If this session later carries a message saying the tools changed, any name it lists under "added" or "replaced" may be called directly, even though the tools field of a request does not list it.`,
      },
    ],

    custom: false,

    permissions: {
      tools: { deny: ["create_session"] },
      skills: { allow: ["*"] },
      mcps: { allow: ["*"] },
    },
  },
];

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

export function factoryDocuments(): FactoryDocuments {
  return copyOf({
    models: FACTORY_MODELS,
    settings: FACTORY_SETTINGS,
    agents: FACTORY_AGENTS,
    mcp: FACTORY_MCP_CONFIG,
  });
}

function copyOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
