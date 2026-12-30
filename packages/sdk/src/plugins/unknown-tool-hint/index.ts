import { Message, ToolCallContext } from "@ai-zen/agents-core";
import type { Tool, UnknownToolContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { describe } from "../../app/document.js";
import { DENY_ALL, verdictOf } from "../agents/Permissions.js";
import { CALL_MCP_TOOL } from "../mcp/mcpTools.js";
import type { McpConnectable } from "../mcp/records.js";

const ALIAS_PREFIX = "mcp__";

const ALIAS_SEPARATOR = "__";

type UnknownToolHintDeps = Pick<App, "mcp" | "sessions" | "agents" | "hasService">;

export class UnknownToolHintPlugin implements Plugin {
  readonly id = "unknown-tool-hint";

  install(app: App): void {
    app.pipeline("unknownTool", async (ctx: UnknownToolContext) => {
      const toolName = ctx.tool_call.function?.name ?? "unknown";

      if (toolName.startsWith(ALIAS_PREFIX)) return await aliasedCall(app, ctx, toolName);

      const hasMcp = await hasMcpServers(app, ctx.agent.cwd);

      const hasCallMcpTool = ctx.available_tools.some((tool) => tool.name === CALL_MCP_TOOL);

      if (hasMcp && !hasCallMcpTool) {
        return `Tool "${toolName}" does not exist. An MCP server is configured, but the ${CALL_MCP_TOOL} permission is disabled — adjust permissions if you need to use MCP tools.`;
      }
      if (hasMcp && hasCallMcpTool) {
        return `Tool "${toolName}" does not exist. To call MCP tools, use ${CALL_MCP_TOOL}, or name the tool as "${ALIAS_PREFIX}<server>${ALIAS_SEPARATOR}<method>".`;
      }
      return `Tool "${toolName}" does not exist.`;
    });
  }
}

async function aliasedCall(
  app: UnknownToolHintDeps,
  ctx: UnknownToolContext,
  toolName: string,
): Promise<string> {
  const cwd = ctx.agent.cwd;

  if (!app.hasService("mcp")) return noSuchServer(toolName, []);

  const mcp = app.mcp;
  const servers = await mcp.config.servers(cwd);
  const known = servers.map((entry) => entry.id);

  const parsed = aliasIn(toolName, servers);
  if (parsed === undefined) return noSuchServer(toolName, known);
  const { server, method } = parsed;

  const callTool = ctx.available_tools.find((tool) => tool.name === CALL_MCP_TOOL);
  if (callTool === undefined) {
    return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: the "tools" permission does not allow "${CALL_MCP_TOOL}" — adjust permissions if you need to use MCP tools.`;
  }

  if (!(await allowsServer(app, ctx.agent.session_id, server.id))) {
    return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: the "mcps" permission does not allow the MCP server "${server.id}".`;
  }

  let manifest = mcp.connections.manifestOf(cwd, server.id);
  if (manifest === undefined) {
    try {
      manifest = await mcp.connections.connect(cwd, server);
    } catch (cause) {
      return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: connecting to MCP server "${server.id}" failed: ${describe(cause)}`;
    }
  }
  if (manifest.tools.every((tool) => tool.name !== method)) {
    const methods = manifest.tools.map((tool) => tool.name).join(", ") || "(none)";
    return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: MCP server "${server.id}" does not have a method named "${method}". Methods: ${methods}.`;
  }

  const result = await callTool.call(
    { server: server.id, tool: method, arguments: ctx.tool_call.function?.arguments ?? "" },
    nestedContextOf(ctx, callTool),
  );

  return typeof result === "string"
    ? result
    : `Tool "${toolName}" does not exist. Cannot hand back the result of "${server.id}.${method}" here: it carries media blocks, which this alias form cannot return — call ${CALL_MCP_TOOL} instead.`;
}

function aliasIn(
  toolName: string,
  servers: readonly McpConnectable[],
): { readonly server: McpConnectable; readonly method: string } | undefined {
  const tail = toolName.slice(ALIAS_PREFIX.length);
  const matched = servers
    .filter((entry) => tail.startsWith(`${entry.id}${ALIAS_SEPARATOR}`))

    .sort((left, right) => right.id.length - left.id.length)[0];
  if (matched === undefined) return undefined;
  return {
    server: matched,
    method: tail.slice(matched.id.length + ALIAS_SEPARATOR.length),
  };
}

function noSuchServer(toolName: string, known: readonly string[]): string {
  const tail = toolName.slice(ALIAS_PREFIX.length);
  return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: no MCP server name starts "${tail}". Known servers: ${known.join(", ") || "(none)"}.`;
}

async function allowsServer(
  app: UnknownToolHintDeps,
  session_id: string | undefined,
  server: string,
): Promise<boolean> {
  const row = session_id === undefined ? undefined : await app.sessions.row(session_id);
  const permissions =
    row === undefined ? DENY_ALL : (app.agents.get(row.agent_id)?.permissions ?? DENY_ALL);
  return verdictOf(permissions, "mcps", server) === undefined;
}

function nestedContextOf(ctx: UnknownToolContext, tool: Tool): ToolCallContext {
  return new ToolCallContext({
    agent: ctx.agent,
    cwd: ctx.agent.cwd,
    session_id: ctx.agent.session_id,
    tool_call: ctx.tool_call,
    tool,
    result_message: Message.Tool(ctx.tool_call),
    signal: ctx.signal,
  });
}

async function hasMcpServers(app: UnknownToolHintDeps, cwd: string): Promise<boolean> {
  if (!app.hasService("mcp")) return false;
  const entries = await app.mcp.config.entries(cwd);

  return entries.some((entry) => entry.server.disabled !== true);
}
