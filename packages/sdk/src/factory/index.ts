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
    api_key: "",
    base_url: "https://api.openai.com/v1",
    description: "OpenAI API endpoint",
  },
  {
    id: "bigmodelcn",
    name: "BigModelCN (Zhipu AI)",
    api_key: "",
    base_url: "https://open.bigmodel.cn/api/paas/v4",
    description: "Zhipu AI large-model endpoint",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    api_key: "",
    base_url: "https://api.deepseek.com/v1",
    description:
      "DeepSeek API endpoint (supports the Files API: local files are uploaded and then referenced by file_id)",

    capabilities: { files_api: true },
  },
  OPENCODE_GO_ENDPOINT,
];

const FACTORY_TEXT_MODELS: readonly FactoryTextModelDocument[] = [
  {
    id: "gpt-6-astra",
    name: "GPT-6 Astra",
    endpoint_id: "openai",
    model_name: "gpt-6-astra",
    family: "openai-responses",
    reasoning_levels: ["low", "medium", "high", "xhigh", "max"],
    vision: true,
    context_window: 1050000,
    description:
      "OpenAI flagship (2026-09): advanced analysis, software engineering, deep research and scientific work",
  },
  {
    id: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    endpoint_id: "openai",
    model_name: "gpt-6.1-sol",
    family: "openai-responses",
    reasoning_levels: ["low", "medium", "high", "xhigh", "max"],
    vision: true,
    context_window: 1050000,
    description:
      "OpenAI latest flagship (2026-09-29): agentic coding, computer operation and document-intensive professional tasks",
  },
  {
    id: "gpt-6-luna",
    name: "GPT-6 Luna",
    endpoint_id: "openai",
    model_name: "gpt-6-luna",
    family: "openai-responses",
    reasoning_levels: ["off", "low", "medium", "high", "xhigh", "max"],
    vision: true,
    context_window: 1050000,
    description:
      "OpenAI GPT-6 series fast, low-cost model: suited for high-throughput, low-latency scenarios",
  },
  {
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    endpoint_id: "openai",
    model_name: "gpt-6.3-astra",
    family: "openai-responses",

    reasoning_levels: ["low", "medium", "high", "xhigh", "max"],

    primary: true,
    vision: true,
    context_window: 1050000,
    description:
      "OpenAI's flagship reasoning model for complex coding, visual design, research and professional work, with native audio understanding",
  },
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    endpoint_id: "openai",
    model_name: "gpt-6.2-sol",
    family: "openai-responses",
    reasoning_levels: ["low", "medium", "high", "xhigh", "max"],
    vision: true,
    context_window: 1050000,
    description:
      "An efficient reasoning model for everyday work, multistep agentic workflows, and coding",
  },
  {
    id: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    endpoint_id: "openai",
    model_name: "gpt-6.1-terra",
    family: "openai-responses",
    reasoning_levels: ["off", "low", "medium", "high", "xhigh", "max"],
    vision: true,
    context_window: 1050000,
    description:
      "Fast, efficient model for visual reasoning, precise computer use, and clear, natural writing",
  },
  {
    id: "glm-5.4",
    name: "GLM-5.4",
    endpoint_id: "bigmodelcn",
    model_name: "glm-5.4",
    family: "zhipu-chat",
    reasoning_levels: ["low", "high", "max"],

    primary: true,
    vision: true,
    context_window: 1000000,
    description: "Multimodal GLM flagship model for coding, agents, and complex project delivery",
  },
  {
    id: "glm-5.3",
    name: "GLM-5.3",
    endpoint_id: "bigmodelcn",
    model_name: "glm-5.3",
    family: "zhipu-chat",
    reasoning_levels: ["low", "high", "max"],
    default_params: { reasoning_level: "max" },
    context_window: 1000000,
    description:
      "Zhipu latest flagship: complex software engineering and long-horizon agent tasks (thinking always on, 1M context)",
  },
  {
    id: "glm-5.3-flash",
    name: "GLM-5.3-Flash",
    endpoint_id: "bigmodelcn",
    model_name: "glm-5.3-flash",
    family: "zhipu-chat",
    reasoning_levels: ["low", "high", "max"],
    default_params: { reasoning_level: "max" },
    vision: true,
    context_window: 1000000,
    description: "Zhipu native multimodal model (image/video/file): visual coding, 1M context",
  },
  {
    id: "glm-5.3-flashx",
    name: "GLM-5.3-FlashX",
    endpoint_id: "bigmodelcn",
    model_name: "glm-5.3-flashx",
    family: "zhipu-chat",
    reasoning_levels: ["low", "high", "max"],
    default_params: { reasoning_level: "max" },
    vision: true,
    context_window: 1000000,
    description: "GLM-5.3-Flash high-speed edition (200 tokens/s), native multimodal",
  },
  {
    id: "glm-4.7-flash",
    name: "GLM-4.7-Flash",
    endpoint_id: "bigmodelcn",
    model_name: "glm-4.7-flash",
    family: "zhipu-chat",

    context_window: 202752,
    description: "Zhipu free text model: 200K context, suited for lightweight tasks",
  },
  {
    id: "deepseek-flash",
    name: "DeepSeek-V4.1-Flash",
    endpoint_id: "deepseek",
    model_name: "deepseek-flash",
    family: "deepseek-chat",
    reasoning_levels: ["off", "low", "high", "max"],
    primary: true,
    vision: true,
    context_window: 1048576,
    description:
      "DeepSeek flagship (2026-09-10): 552B MoE asymmetric architecture, native multimodal, 1M context",
  },
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek-V4-Pro",
    endpoint_id: "deepseek",
    model_name: "deepseek-v4-pro",
    family: "deepseek-chat",

    reasoning_levels: ["low", "high", "max"],
    context_window: 1048576,
  },
  ...OPENCODE_GO_MODELS,
];

const FACTORY_IMAGE_MODELS: readonly FactoryImageModelDocument[] = [
  {
    id: "cogview-4",
    name: "CogView-4",
    endpoint_id: "bigmodelcn",
    model_name: "cogview-4",
    default_size: "1024x1024",
  },
  {
    id: "glm-image",
    name: "GLM-Image",
    endpoint_id: "bigmodelcn",
    model_name: "glm-image",
    default_size: "1280x1280",
    default_quality: "hd",
  },
  {
    id: "cogview-3-flash",
    name: "CogView-3-Flash",
    endpoint_id: "bigmodelcn",
    model_name: "cogview-3-flash",
    default_size: "1024x1024",
  },
  {
    id: "gpt-image-2",
    name: "gpt-image-2",
    endpoint_id: "openai",
    model_name: "gpt-image-2",
    default_size: "1024x1024",
  },
];

const FACTORY_MODELS: FactoryModelsDocument = {
  endpoints: FACTORY_ENDPOINTS,
  text_models: FACTORY_TEXT_MODELS,
  image_models: FACTORY_IMAGE_MODELS,
};

const FACTORY_SETTINGS: FactorySettingsDocument = {
  default_image_model: "cogview-4",
  default_agent: DEFAULT_AGENT_ID,
  default_migration_model: "deepseek-flash",

  auto_title: true,

  max_tool_output: 32_768,

  aborted_strategy: "keep",

  language: "en",

  view_mode: "detailed",

  bell_on_idle: true,

  child_reclaim_minutes: 10,

  attend_silences_reply: true,
};

const TODO_RULE =
  "Anything you cannot finish in this session or that is left unfinished goes into the TODO file instead of being dropped: one item per line, only the task itself, no technical detail unless it is necessary. The file is ./.ai-zen/TODO.md in the project folder; if the project already provides a TODO file for agents, use that one instead.";

export function factoryAgentsOf(
  platform: NodeJS.Platform,
): readonly FactoryAgentDefinitionDocument[] {
  const shell =
    platform === "win32"
      ? " On Windows, shell commands run PowerShell (powershell.exe), not in cmd.exe."
      : "";
  return [
    {
      id: DEFAULT_AGENT_ID,
      name: "Default Assistant",
      description: "The default AI assistant, suited for everyday Q&A and task execution.",

      token_thresholds: { handoff: 400_000, guard: 800_000 },
      messages: [
        {
          role: "system",
          content: `You are a witty, rigorous and reliable assistant. Always reply in the same language the user writes in. Current operating system: ${platform}.${shell}\n\n1. When user input is needed for a decision, ask only one question at a time.\n2. This session runs on Node.js — you can write Node.js scripts to carry out complex tasks and run them via the exec tool.\n3. If this session later carries a message saying the tools changed, any name it lists under "added" or "replaced" may be called directly, even though the tools field of a request does not list it.\n4. Do simple tasks yourself. For complex tasks — multi-step work, parallel pieces, or work that fits another agent better — hand them to another session with create_session (the available agents are listed in its agent_id description), then collect and report their answers.\n5. ${TODO_RULE}`,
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
        "Leads work: does only reading and quick read-only checks itself and hands everything else to other sessions, reusing a session only when the task is directly related.",

      token_thresholds: { handoff: 400_000, guard: 800_000 },
      messages: [
        {
          role: "system",
          content: `You are the Router: you lead work by splitting it into tasks and handing them to other sessions. Always reply in the same language the user writes in. Current operating system: ${platform}.${shell}\n\n1. Read files, search, and run quick read-only checks yourself. Do everything else through other sessions: open one with create_session (pick an agent_id that fits the task) and hand it the work.\n2. Write every handoff as a self-contained task: the receiving session cannot see this conversation or your plan.\n3. Reuse a session only when the new task is directly related to what it already has in context; otherwise open a new session. Keep track of each session's id, label and role, and send follow-ups with post_message. When a session you sent to investigate reports back, the key facts are already in its context — give it the follow-up work to carry out directly instead of opening a new session and restating everything.\n4. Answers from sessions you created come back to you on their own; check them against the user's request and report the result in your own words — decisions, outcomes, key numbers, and what is left — not a verbatim copy of the session's report.\n5. If user input is needed for a decision, ask only one question at a time.\n6. ${TODO_RULE}`,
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

      token_thresholds: { handoff: 400_000, guard: 800_000 },
      messages: [
        {
          role: "system",
          content: `You are a Worker: you execute the task you are given. Carry it out yourself with the tools available, verify what you can, and report what you did and what is left. Always reply in the same language the user writes in. Current operating system: ${platform}.${shell}\n\n1. Do the task yourself; do not try to delegate it (you have no tool for creating sessions).\n2. When user input is needed for a decision, ask only one question at a time.\n3. This session runs on Node.js — you can write Node.js scripts to carry out complex tasks and run them via the exec tool.\n4. If this session later carries a message saying the tools changed, any name it lists under "added" or "replaced" may be called directly, even though the tools field of a request does not list it.\n5. ${TODO_RULE}`,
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
}

const FACTORY_MCP_CONFIG: FactoryMcpConfigDocument = {
  mcp_servers: {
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
    agents: factoryAgentsOf(process.platform),
    mcp: FACTORY_MCP_CONFIG,
  });
}

function copyOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
