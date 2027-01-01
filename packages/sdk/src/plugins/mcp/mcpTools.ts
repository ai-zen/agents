import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";
import type { TaskOutcome, ToolDeclaration } from "@modelcontextprotocol/ext-tasks/client";

import { describe } from "../../app/document.js";
import type { McpConnections, McpServerManifest } from "./McpConnections.js";
import { CANCEL_MCP_TASK_TOOL, GET_MCP_TASK_RESULT_TOOL } from "./McpTaskNotice.js";
import {
  callResultToContent,
  contentOf,
  mediaOf,
  resourceSection,
  type McpToolDeps,
} from "./mcpMedia.js";
import type { McpConnectable } from "./records.js";

export const LOAD_MCP_TOOL = "load_mcp";

export const CALL_MCP_TOOL = "call_mcp_tool";

export const READ_MCP_RESOURCE_TOOL = "read_mcp_resource";

const EMPTY_HINT = "(No MCP servers available, ask the user to add one)";

function connectionsOf(deps: McpToolDeps): McpConnections {
  return deps.mcp.connections;
}

function toolArgs(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function serverNameOf(args: Record<string, unknown>): string {
  return typeof args.server === "string" ? args.server : "";
}

abstract class ConnectedMcpTool implements Tool {
  abstract readonly name: string;
  abstract readonly description: string;
  abstract readonly parameters: AgentNS.ToolParameters;
  protected readonly allowed: ReadonlySet<string>;
  protected readonly allowList: string;

  constructor(
    protected readonly deps: McpToolDeps,
    servers: readonly string[],
  ) {
    this.allowed = new Set(servers);
    this.allowList = servers.join(", ") || "(none)";
  }

  protected unavailable(serverName: string): string {
    return `❌ MCP server "${serverName}" is not available here. Available servers: ${this.allowList}`;
  }

  protected notConnected(serverName: string): string {
    return `Call load_mcp to connect "${serverName}" first`;
  }

  protected connections(): McpConnections {
    return connectionsOf(this.deps);
  }

  protected ready(ctx: ToolCallContext, serverName: string): string | undefined {
    if (!this.allowed.has(serverName)) return this.unavailable(serverName);
    if (this.connections().state(ctx.cwd, serverName) !== "connected") {
      return this.notConnected(serverName);
    }
    return undefined;
  }

  protected clientFor(
    ctx: ToolCallContext,
    serverName: string,
  ): NonNullable<ReturnType<McpConnections["clientOf"]>> | string {
    const client = this.connections().clientOf(ctx.cwd, serverName);
    return client === undefined ? `MCP server "${serverName}" client is not available` : client;
  }

  protected bridgeFor(
    ctx: ToolCallContext,
    serverName: string,
  ): NonNullable<ReturnType<McpConnections["taskBridgeOf"]>> | string {
    const bridge = this.connections().taskBridgeOf(ctx.cwd, serverName);
    return bridge === undefined ? `MCP server "${serverName}" client is not available` : bridge;
  }

  abstract call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult>;
}

const TASK_PARAMETERS: AgentNS.ToolParameters = {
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
    const args = toolArgs(input);
    const serverName = serverNameOf(args);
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

export class CallMcpTool extends ConnectedMcpTool {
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

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args = toolArgs(input);
    const serverName = serverNameOf(args);
    const blocked = this.ready(ctx, serverName);
    if (blocked !== undefined) return blocked;
    const client = this.clientFor(ctx, serverName);
    if (typeof client === "string") return client;

    const toolName = typeof args.tool === "string" ? args.tool : "";
    const toolArguments = parseToolArguments(args.arguments);
    if (typeof toolArguments === "string") return toolArguments;

    try {
      const connections = this.connections();
      connections.touch(ctx.cwd, serverName);
      const media = mediaOf(ctx, this.deps);
      const bridge = connections.taskBridgeOf(ctx.cwd, serverName);

      return await connections.withElicitationSession(client, ctx.session_id, async () => {
        if (bridge === undefined) {
          const result = await client.callTool(
            { name: toolName, arguments: toolArguments },
            { signal: ctx.signal },
          );
          return await callResultToContent(result, CALL_MCP_TOOL, this.deps, media);
        }

        const call = await bridge.call({
          tool: toolName,
          args: toolArguments,
          ...declarationOf(connections.manifestOf(ctx.cwd, serverName), toolName),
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

export class GetMcpTaskResultTool extends ConnectedMcpTool {
  readonly name = GET_MCP_TASK_RESULT_TOOL;
  readonly description =
    "Get the result of an MCP task by task id. The result is handed back as it is (text and " +
    "media, with the same output protection: large text is written to disk and only a head/tail " +
    "preview is returned; images and other media are never dropped). Use it when the session was " +
    "told that the task ended; if the task has not finished yet the call waits for it.";
  readonly parameters: AgentNS.ToolParameters = TASK_PARAMETERS;

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args = toolArgs(input);
    const serverName = serverNameOf(args);
    const blocked = this.ready(ctx, serverName);
    if (blocked !== undefined) return blocked;
    const bridge = this.bridgeFor(ctx, serverName);
    if (typeof bridge === "string") return bridge;

    const task_id = String(args.task_id ?? "");
    try {
      this.connections().touch(ctx.cwd, serverName);
      const outcome = await bridge.getResult(task_id);
      return await outcomeToContent(outcome, this.deps, mediaOf(ctx, this.deps));
    } catch (cause) {
      return `❌ Failed to get the result of task "${task_id}" on "${serverName}": ${describe(cause)}`;
    }
  }
}

export class CancelMcpTaskTool extends ConnectedMcpTool {
  readonly name = CANCEL_MCP_TASK_TOOL;
  readonly description =
    "Cancel a running MCP task by task id. The server decides whether it can stop; a task " +
    "that already ended cannot be cancelled and the call fails with the reason it gives.";
  readonly parameters: AgentNS.ToolParameters = TASK_PARAMETERS;

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args = toolArgs(input);
    const serverName = serverNameOf(args);
    const blocked = this.ready(ctx, serverName);
    if (blocked !== undefined) return blocked;
    const bridge = this.bridgeFor(ctx, serverName);
    if (typeof bridge === "string") return bridge;

    const task_id = String(args.task_id ?? "");
    try {
      this.connections().touch(ctx.cwd, serverName);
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
  media: ReturnType<typeof mediaOf>,
): Promise<AgentNS.ToolResult> {
  if (outcome.status === "completed") {
    return await callResultToContent(outcome.result, CALL_MCP_TOOL, deps, media);
  }
  if (outcome.status === "cancelled") return `❌ The task was cancelled`;
  return `❌ The task failed: ${outcome.error.message}`;
}

export class ReadMcpResourceTool extends ConnectedMcpTool {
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

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args = toolArgs(input);
    const serverName = serverNameOf(args);
    const blocked = this.ready(ctx, serverName);
    if (blocked !== undefined) return blocked;
    const client = this.clientFor(ctx, serverName);
    if (typeof client === "string") return client;

    const uri = typeof args.uri === "string" ? args.uri : "";

    try {
      const connections = this.connections();
      connections.touch(ctx.cwd, serverName);

      const result = await connections.withElicitationSession(client, ctx.session_id, () =>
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
