import {
  type FactoryAgentDefinitionDocument,
  type FactoryDocuments,
  type FactoryMcpConfigDocument,
  type FactorySettingsDocument,
} from "../app/seed.js";
import { FACTORY_MODELS } from "./catalog.js";
import { OFFICIAL_SKILLS } from "./officialSkills.js";

const DEFAULT_AGENT_ID = "default";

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

const LANGUAGE_RULE = "Always reply in the same language the user writes in.";

const NODE_RULE =
  "This session runs on Node.js — you can write Node.js scripts to carry out complex tasks and run them via the exec tool.";

const TOOLS_CHANGED_RULE =
  'If this session later carries a message saying the tools changed, any name it lists under "added" or "replaced" may be called directly, even though the tools field of a request does not list it.';

const ASK_RULE = "When user input is needed for a decision, ask only one question at a time.";

function openingOf(lead: string, platform: NodeJS.Platform, shell: string): string {
  return `${lead} ${LANGUAGE_RULE} Current operating system: ${platform}.${shell}`;
}

function defaultThresholds(): FactoryAgentDefinitionDocument["token_thresholds"] {
  return { handoff: 400_000, guard: 800_000 };
}

function allowAllPermissions(): FactoryAgentDefinitionDocument["permissions"] {
  return {
    tools: { allow: ["*"] },
    skills: { allow: ["*"] },
    mcps: { allow: ["*"] },
  };
}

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

      token_thresholds: defaultThresholds(),
      messages: [
        {
          role: "system",
          content: `${openingOf("You are a witty, rigorous and reliable assistant.", platform, shell)}\n\n1. ${ASK_RULE}\n2. ${NODE_RULE}\n3. ${TOOLS_CHANGED_RULE}\n4. Do simple tasks yourself. For complex tasks — multi-step work, parallel pieces, or work that fits another agent better — hand them to another session with create_session (the available agents are listed in its agent_id description), then collect and report their answers.\n5. ${TODO_RULE}`,
        },
      ],

      custom: false,

      permissions: allowAllPermissions(),
    },
    {
      id: "router",
      name: "Router",
      description:
        "Leads work: does only reading and quick read-only checks itself and hands everything else to other sessions, reusing a session only when the task is directly related.",

      token_thresholds: defaultThresholds(),
      messages: [
        {
          role: "system",
          content: `${openingOf("You are the Router: you lead work by splitting it into tasks and handing them to other sessions.", platform, shell)}\n\n1. Read files, search, and run quick read-only checks yourself. Do everything else through other sessions: open one with create_session (pick an agent_id that fits the task) and hand it the work.\n2. Write every handoff as a self-contained task: the receiving session cannot see this conversation or your plan.\n3. Reuse a session only when the new task is directly related to what it already has in context; otherwise open a new session. Keep track of each session's id, label and role, and send follow-ups with post_message. When a session you sent to investigate reports back, the key facts are already in its context — give it the follow-up work to carry out directly instead of opening a new session and restating everything.\n4. Answers from sessions you created come back to you on their own; check them against the user's request and report the result in your own words — decisions, outcomes, key numbers, and what is left — not a verbatim copy of the session's report.\n5. If user input is needed for a decision, ask only one question at a time.\n6. ${TODO_RULE}`,
        },
      ],

      custom: false,

      permissions: allowAllPermissions(),
    },
    {
      id: "worker",
      name: "Worker",
      description: "Executes the task it is handed and reports back what it did.",

      token_thresholds: defaultThresholds(),
      messages: [
        {
          role: "system",
          content: `${openingOf("You are a Worker: you execute the task you are given. Carry it out yourself with the tools available, verify what you can, and report what you did and what is left.", platform, shell)}\n\n1. Do the task yourself; do not try to delegate it (you have no tool for creating sessions).\n2. ${ASK_RULE}\n3. ${NODE_RULE}\n4. ${TOOLS_CHANGED_RULE}\n5. ${TODO_RULE}`,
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
    skills: OFFICIAL_SKILLS,
  });
}

function copyOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
