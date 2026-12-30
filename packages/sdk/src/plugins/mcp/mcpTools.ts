import type { AgentNS, ModelDeclaration, Tool, ToolCallContext } from "@ai-zen/agents-core";
import type { TaskOutcome, ToolDeclaration } from "@modelcontextprotocol/ext-tasks/client";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import type { EndpointRow } from "../models/records.js";
import { assetSectionOf } from "../asset/records.js";
import type { DomainName } from "../workspace/Sources.js";
import { guardOutput, headTailPreview, type GuardDumpFile } from "../builtin-tools/outputGuard.js";
import { withElicitationSession } from "./McpElicitation.js";
import type { McpConnections, McpServerManifest } from "./McpConnections.js";
import { CANCEL_MCP_TASK_TOOL, GET_MCP_TASK_RESULT_TOOL } from "./McpTaskNotice.js";
import type { McpConnectable } from "./records.js";

export const LOAD_MCP_TOOL = "load_mcp";

export const CALL_MCP_TOOL = "call_mcp_tool";

export const READ_MCP_RESOURCE_TOOL = "read_mcp_resource";

const EMPTY_HINT = "(No MCP servers available, ask the user to add one)";

export type McpToolDeps = Pick<
  App,
  "models" | "settings" | "assets" | "mcp" | "clock" | "translator"
>;

function connectionsOf(deps: McpToolDeps): McpConnections {
  return deps.mcp.connections;
}

export class LoadMcpTool implements Tool {
  readonly name = LOAD_MCP_TOOL;
  readonly description =
    "Connect to the specified MCP server and get the list of tools, resources and skills it exposes. Pass include_manifest=false to only establish the connection without returning the manifest (useful when the manifest is already in context). Pass reconnect=true to drop the existing connection and connect again (a fresh MCP session), e.g. after the server restarted or changed its tools.";
  readonly parameters: AgentNS.ToolParameters;

  constructor(
    private readonly deps: McpToolDeps,

    private readonly servers: readonly McpConnectable[],
  ) {
    this.parameters = loadParameters(servers);
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    const config = this.servers.find((server) => server.id === serverName);

    if (config === undefined) return `❌ MCP server "${serverName}" is not configured`;

    const includeManifest = args.include_manifest !== false;
    const reconnect = args.reconnect === true;

    const connections = connectionsOf(this.deps);
    let manifest: McpServerManifest | undefined;
    if (reconnect) {
      await connections.disconnect(ctx.cwd, serverName);
    } else {
      manifest = connections.manifestOf(ctx.cwd, serverName);
      if (manifest !== undefined) connections.touch(ctx.cwd, serverName);
    }
    if (manifest === undefined) {
      try {
        manifest = await connections.connect(ctx.cwd, config);
      } catch (cause) {
        return `Failed to connect to "${serverName}": ${describe(cause)}`;
      }
    }

    if (!includeManifest) {
      return JSON.stringify({
        server: serverName,
        connected: true,
        tools: manifest.tools.length,
        resources: manifest.resources.length,
        skills: manifest.skills.length,
      });
    }

    return JSON.stringify({
      tools: manifest.tools,
      resources: manifest.resources,

      ...(manifest.skills.length > 0 ? { skills: manifest.skills } : {}),
    });
  }
}

function loadParameters(servers: readonly McpConnectable[]): AgentNS.ToolParameters {
  const description =
    servers.length === 0
      ? `MCP server name ${EMPTY_HINT}`
      : (() => {
          const lines = servers
            .map((server) => `  - ${server.id}: ${server.description ?? "No description"}`)
            .join("\n");
          return `MCP server name\n\nAvailable MCP servers:\n${lines}`;
        })();

  return {
    type: "object",
    properties: {
      server: {
        type: "string",
        description,
        ...(servers.length === 0 ? {} : { enum: servers.map((server) => server.id) }),
      },
      include_manifest: {
        type: ["boolean", "null"],
        description:
          "Whether to return the server's full capability manifest (tools and resources). null means true. If the manifest is already in your context (for example it was loaded earlier in this session but the connection was dropped after a process restart), set it to false to only establish the connection and return a summary, saving context tokens",
        default: true,
      },
      reconnect: {
        type: "boolean",
        description:
          "Whether to drop an existing connection to the server and connect again before answering (default false: a connected server is reused). Use it when the server restarted or its tools changed and the connection may be stale",
        default: false,
      },
    },
    required: ["server", "include_manifest"],
    additionalProperties: false,
  };
}

export class CallMcpTool implements Tool {
  readonly name = CALL_MCP_TOOL;
  readonly description =
    "Call a tool exposed by a connected MCP server. " +
    'The same tool can be called directly as "mcp__<server>__<tool>", with the tool\'s own ' +
    "arguments instead of this tool's parameters: that call and this one are the same. " +
    "Large text output is written to disk and only a head/tail preview is returned; images, " +
    "audio and other media are preserved: an image is stored as an asset of this machine and " +
    "reaches the model as a file_id block when the endpoint supports the Files API (uploaded " +
    "once, when the asset is stored) or inlined as base64 otherwise; other media is inlined as base64.";
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      server: { type: "string", description: "MCP server name" },
      tool: { type: "string", description: "Tool name" },
      arguments: {
        type: "string",
        description:
          'Tool arguments as a JSON object string, e.g. "{\\"path\\":\\"/tmp\\"}". ' +
          'Pass "{}" when the tool takes no arguments.',
      },
    },
    required: ["server", "tool", "arguments"],
    additionalProperties: false,
  };

  readonly requires: DomainName = "assets";

  private readonly allowed: ReadonlySet<string>;
  private readonly allowList: string;

  constructor(
    private readonly deps: McpToolDeps,
    servers: readonly string[],
  ) {
    this.allowed = new Set(servers);
    this.allowList = servers.join(", ") || "(none)";
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    if (!this.allowed.has(serverName)) {
      return `❌ MCP server "${serverName}" is not available here. Available servers: ${this.allowList}`;
    }

    if (connectionsOf(this.deps).state(ctx.cwd, serverName) !== "connected") {
      return `Call load_mcp to connect "${serverName}" first`;
    }

    const client = connectionsOf(this.deps).clientOf(ctx.cwd, serverName);
    if (client === undefined) return `MCP server "${serverName}" client is not available`;

    const toolName = typeof args.tool === "string" ? args.tool : "";
    const toolArguments = parseToolArguments(args.arguments);
    if (typeof toolArguments === "string") return toolArguments;

    try {
      connectionsOf(this.deps).touch(ctx.cwd, serverName);
      const media = mediaOf(ctx, this.deps);
      const bridge = connectionsOf(this.deps).taskBridgeOf(ctx.cwd, serverName);

      return await withElicitationSession(client, ctx.session_id, async () => {
        if (bridge === undefined) {
          const result = await client.callTool(
            { name: toolName, arguments: toolArguments },
            { signal: ctx.signal },
          );
          return await callResultToContent(result, this.deps, media);
        }

        const call = await bridge.call({
          tool: toolName,
          args: toolArguments,
          ...declarationOf(connectionsOf(this.deps).manifestOf(ctx.cwd, serverName), toolName),
          ...(ctx.session_id === undefined ? {} : { session_id: ctx.session_id }),
          ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
        });
        if (call.kind === "task") return taskHandleText(serverName, call.task_id);
        return await outcomeToContent(call.outcome, this.deps, media);
      });
    } catch (cause) {
      return `❌ Failed to call "${toolName}": ${describe(cause)}`;
    }
  }
}

export class GetMcpTaskResultTool implements Tool {
  readonly name = GET_MCP_TASK_RESULT_TOOL;
  readonly description =
    "Get the result of an MCP task by task id. The result is handed back as it is (text and " +
    "media, with the same output protection: large text is written to disk and only a head/tail " +
    "preview is returned; images and other media are never dropped). Use it when the session was " +
    "told that the task ended; if the task has not finished yet the call waits for it.";
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      server: { type: "string", description: "MCP server name" },
      task_id: {
        type: "string",
        description: "Task id returned when the task was started",
      },
    },
    required: ["server", "task_id"],
    additionalProperties: false,
  };

  readonly requires: DomainName = "assets";

  private readonly allowed: ReadonlySet<string>;
  private readonly allowList: string;

  constructor(
    private readonly deps: McpToolDeps,
    servers: readonly string[],
  ) {
    this.allowed = new Set(servers);
    this.allowList = servers.join(", ") || "(none)";
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    if (!this.allowed.has(serverName)) {
      return `❌ MCP server "${serverName}" is not available here. Available servers: ${this.allowList}`;
    }
    if (connectionsOf(this.deps).state(ctx.cwd, serverName) !== "connected") {
      return `Call load_mcp to connect "${serverName}" first`;
    }
    const bridge = connectionsOf(this.deps).taskBridgeOf(ctx.cwd, serverName);
    if (bridge === undefined) return `MCP server "${serverName}" client is not available`;

    const task_id = String(args.task_id ?? "");
    try {
      connectionsOf(this.deps).touch(ctx.cwd, serverName);
      const outcome = await bridge.getResult(task_id);
      return await outcomeToContent(outcome, this.deps, mediaOf(ctx, this.deps));
    } catch (cause) {
      return `❌ Failed to get the result of task "${task_id}" on "${serverName}": ${describe(cause)}`;
    }
  }
}

export class CancelMcpTaskTool implements Tool {
  readonly name = CANCEL_MCP_TASK_TOOL;
  readonly description =
    "Cancel a running MCP task by task id. The server decides whether it can stop; a task " +
    "that already ended cannot be cancelled and the call fails with the reason it gives.";
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      server: { type: "string", description: "MCP server name" },
      task_id: {
        type: "string",
        description: "Task id returned when the task was started",
      },
    },
    required: ["server", "task_id"],
    additionalProperties: false,
  };

  private readonly allowed: ReadonlySet<string>;
  private readonly allowList: string;

  constructor(
    private readonly deps: McpToolDeps,
    servers: readonly string[],
  ) {
    this.allowed = new Set(servers);
    this.allowList = servers.join(", ") || "(none)";
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    if (!this.allowed.has(serverName)) {
      return `❌ MCP server "${serverName}" is not available here. Available servers: ${this.allowList}`;
    }
    if (connectionsOf(this.deps).state(ctx.cwd, serverName) !== "connected") {
      return `Call load_mcp to connect "${serverName}" first`;
    }
    const bridge = connectionsOf(this.deps).taskBridgeOf(ctx.cwd, serverName);
    if (bridge === undefined) return `MCP server "${serverName}" client is not available`;

    const task_id = String(args.task_id ?? "");
    try {
      connectionsOf(this.deps).touch(ctx.cwd, serverName);
      await bridge.cancel(task_id);
      return JSON.stringify({ task_id, cancelled: true });
    } catch (cause) {
      return `❌ Failed to cancel task "${task_id}" on "${serverName}": ${describe(cause)}`;
    }
  }
}

function declarationOf(
  manifest: McpServerManifest | undefined,
  tool: string,
): { declaration?: ToolDeclaration } {
  const found = manifest?.tools.find((item) => item.name === tool);
  if (found === undefined) return {};
  return {
    declaration: {
      name: found.name,
      ...(found.description === "" ? {} : { description: found.description }),
      inputSchema: found.inputSchema as ToolDeclaration["inputSchema"],
      ...(found.execution?.taskSupport === undefined
        ? {}
        : { taskSupport: found.execution.taskSupport }),
    },
  };
}

function taskHandleText(server: string, task_id: string): string {
  return JSON.stringify({
    task: true,
    task_id,
    hint:
      `This is a TASK, not a result: the server accepted the call and is working on it. ` +
      `Nothing comes back through this call. Get the result with ${GET_MCP_TASK_RESULT_TOOL} ` +
      `and the arguments {"server":"${server}","task_id":"${task_id}"}; ` +
      `give it up with ${CANCEL_MCP_TASK_TOOL} and the same two. ` +
      `When the task ends (completed / failed / cancelled) a message about it arrives in this session.`,
  });
}

async function outcomeToContent(
  outcome: TaskOutcome<unknown>,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.ToolResult> {
  if (outcome.status === "completed") return await callResultToContent(outcome.result, deps, media);
  if (outcome.status === "cancelled") return `❌ The task was cancelled`;
  return `❌ The task failed: ${outcome.error.message}`;
}

export class ReadMcpResourceTool implements Tool {
  readonly name = READ_MCP_RESOURCE_TOOL;
  readonly description =
    "Read a resource (document, data, image, or a skill's SKILL.md and its files) from a connected MCP server. Text is returned as-is; an image is stored as an asset of this machine and reaches the model as a file_id block when the endpoint supports the Files API (uploaded once, when the asset is stored) or inlined as base64 otherwise; other media is inlined as base64, and nothing is dropped.";
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      server: { type: "string", description: "MCP server name" },
      uri: { type: "string", description: "Resource URI" },
    },
    required: ["server", "uri"],
    additionalProperties: false,
  };

  readonly requires: DomainName = "assets";

  private readonly allowed: ReadonlySet<string>;
  private readonly allowList: string;

  constructor(
    private readonly deps: McpToolDeps,
    servers: readonly string[],
  ) {
    this.allowed = new Set(servers);
    this.allowList = servers.join(", ") || "(none)";
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    if (!this.allowed.has(serverName)) {
      return `❌ MCP server "${serverName}" is not available here. Available servers: ${this.allowList}`;
    }

    if (connectionsOf(this.deps).state(ctx.cwd, serverName) !== "connected") {
      return `Call load_mcp to connect "${serverName}" first`;
    }
    const client = connectionsOf(this.deps).clientOf(ctx.cwd, serverName);
    if (client === undefined) return `MCP server "${serverName}" client is not available`;

    const uri = typeof args.uri === "string" ? args.uri : "";

    try {
      connectionsOf(this.deps).touch(ctx.cwd, serverName);

      const result = await withElicitationSession(client, ctx.session_id, () =>
        client.readResource({ uri }, { signal: ctx.signal }),
      );

      const contents: readonly unknown[] = result?.contents ?? [];
      const media = mediaOf(ctx, this.deps);

      const sections = await Promise.all(
        contents.map((item) => resourceSection(item, this.deps, media)),
      );
      return await contentOf(READ_MCP_RESOURCE_TOOL, sections, result, media);
    } catch (cause) {
      return `❌ Failed to read resource "${uri}": ${describe(cause)}`;
    }
  }
}

async function callResultToContent(
  raw: unknown,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.ToolResult> {
  const contents = (raw as { content?: unknown[] } | null)?.content ?? [];

  const sections = await Promise.all(contents.map((block) => toMessageSection(block, deps, media)));
  return await contentOf(CALL_MCP_TOOL, sections, raw, media);
}

interface MediaContext {
  readonly model: ModelDeclaration | undefined;
  readonly endpoint: EndpointRow | undefined;
  readonly provider_session_id: string | undefined;

  readonly limit: number;
}

function mediaOf(ctx: ToolCallContext, deps: McpToolDeps): MediaContext {
  return {
    model: ctx.agent?.model?.declaration,

    endpoint: deps.models.endpoint(ctx.agent?.model?.endpoint_id ?? ""),
    provider_session_id: ctx.session_id,

    limit: deps.settings.scoped({ cwd: ctx.cwd }).max_tool_output,
  };
}

const EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "application/pdf": "pdf",
};

async function mediaSection(
  data: string,
  mime: string,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.MessageContentSection> {
  const extension = EXT_BY_MIME[mime] ?? "bin";
  const filename = `mcp-media-${deps.clock.now()}.${extension}`;

  if (mime.startsWith("image/") && !(media.model?.input.includes("image") ?? true)) {
    return {
      type: "text",
      text: `[Image] ${filename} (the current model does not support image input; use a vision-capable model to view it)`,
    };
  }

  try {
    const row = await deps.assets.put(new Uint8Array(Buffer.from(data, "base64")), {
      mime,
      name: filename,

      ...(media.endpoint === undefined ? {} : { endpoint: media.endpoint }),
      ...(media.provider_session_id === undefined
        ? {}
        : { provider_session_id: media.provider_session_id }),
    });
    return assetSectionOf(row);
  } catch (cause) {
    return { type: "text", text: `[media] Failed to convert (${mime}): ${describe(cause)}` };
  }
}

async function resourceSection(
  item: unknown,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.MessageContentSection> {
  const block = (item ?? {}) as { text?: unknown; blob?: unknown; mimeType?: unknown };
  if (typeof block.text === "string") return { type: "text", text: block.text };
  if (typeof block.blob === "string") {
    return await mediaSection(
      block.blob,
      typeof block.mimeType === "string" ? block.mimeType : "application/octet-stream",
      deps,
      media,
    );
  }
  return { type: "text", text: JSON.stringify(item) };
}

async function toMessageSection(
  block: unknown,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.MessageContentSection> {
  const content = (block ?? {}) as {
    type?: string;
    data?: unknown;
    mimeType?: unknown;
    resource?: unknown;
    name?: unknown;
    uri?: unknown;
    text?: unknown;
  };
  switch (content.type) {
    case "image":
      return await mediaSection(
        typeof content.data === "string" ? content.data : "",
        typeof content.mimeType === "string" ? content.mimeType : "image/png",
        deps,
        media,
      );

    case "audio":
      return await mediaSection(
        typeof content.data === "string" ? content.data : "",
        typeof content.mimeType === "string" ? content.mimeType : "audio/wav",
        deps,
        media,
      );

    case "resource":
      return await resourceSection(content.resource, deps, media);

    case "resource_link": {
      const parts = [content.name, content.uri, content.mimeType].filter(
        (part): part is string => typeof part === "string" && part !== "",
      );
      return { type: "text", text: `[resource_link] ${parts.join(" · ")}` };
    }

    case "text":
      return { type: "text", text: typeof content.text === "string" ? content.text : "" };

    default:
      return { type: "text", text: JSON.stringify(block) };
  }
}

interface McpCallOutput {
  readonly sections: readonly AgentNS.MessageContentSection[];

  readonly fullText: string;

  readonly chars: number;

  readonly isError: boolean;
}

async function protectCallOutput(
  tool: string,
  output: McpCallOutput,
  limit: number,
): Promise<AgentNS.ToolResult> {
  const { sections, fullText, chars, isError } = output;

  const guarded = await guardOutput({
    tool,
    content: output,
    isOverLimit: (value) => value.chars > limit,
    dump: (_dir, value): readonly GuardDumpFile[] => [
      { name: "result.txt", content: value.fullText },
    ],
    buildWarning: (ctx) => {
      const preview = headTailPreview(fullText);
      return JSON.stringify({
        outputTooLarge: true,
        ...(isError ? { isError: true } : {}),
        warning:
          `Text output too large: ${chars} characters, exceeding the limit of ${limit} characters. ` +
          `The full text has been written to disk (result.txt); use read to page through it.`,
        files: ctx.files,
        chars,
        ...preview,
      });
    },
  });

  if (typeof guarded === "string") {
    const collapsed: AgentNS.MessageContentSection[] = [];
    let placed = false;
    for (const section of sections) {
      if (section.type === "text") {
        if (!placed) {
          collapsed.push({ type: "text", text: guarded });
          placed = true;
        }
        continue;
      }
      collapsed.push(section);
    }

    return collapsed.length === 1 && collapsed[0].type === "text" ? collapsed[0].text : collapsed;
  }

  const hasMedia = sections.some((section) => section.type !== "text");
  if (!hasMedia) return isError ? `❌ Tool execution failed:\n${fullText}` : fullText;
  return isError ? [{ type: "text", text: "❌ Tool execution failed:" }, ...sections] : sections;
}

async function contentOf(
  tool: string,
  sections: readonly AgentNS.MessageContentSection[],
  raw: unknown,
  media: MediaContext,
): Promise<AgentNS.ToolResult> {
  const isError = Boolean((raw as { isError?: boolean } | null)?.isError);

  if (sections.length === 0) {
    const json = JSON.stringify(raw);
    return await protectCallOutput(
      tool,
      {
        sections: [{ type: "text", text: json }],
        fullText: json,
        chars: json.length,
        isError,
      },
      media.limit,
    );
  }

  const textSections = sections.filter(
    (section): section is AgentNS.TextContentSection => section.type === "text",
  );
  const fullText = textSections.map((section) => section.text).join("\n");
  const chars = textSections.reduce((total, section) => total + section.text.length, 0);

  return await protectCallOutput(tool, { sections, fullText, chars, isError }, media.limit);
}

function parseToolArguments(raw: unknown): Record<string, unknown> | string {
  if (raw === undefined || raw === null || raw === "") return {};

  if (typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw !== "string") {
    return `❌ call_mcp_tool: arguments must be a JSON object string, got: ${JSON.stringify(raw)}`;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    return (
      `❌ call_mcp_tool: arguments is not valid JSON (${describe(cause)}); ` +
      `expected a JSON object string such as {"key":"value"}`
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return `❌ call_mcp_tool: arguments must be a JSON object string, got: ${raw}`;
  }
  return parsed as Record<string, unknown>;
}
