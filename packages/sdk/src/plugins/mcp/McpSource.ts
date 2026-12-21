import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import { serviceOf } from "../../app/App.js";
import type { App } from "../../app/App.js";
import type { Permissions } from "../../modules/definition/Permissions.js";
import type { Candidates, Source } from "../../modules/workspace/Sources.js";
import type { McpConnectable } from "./records.js";
import {
  CALL_MCP_TOOL,
  CallMcpTool,
  CancelMcpTaskTool,
  GetMcpTaskResultTool,
  LOAD_MCP_TOOL,
  LoadMcpTool,
  READ_MCP_RESOURCE_TOOL,
  ReadMcpResourceTool,
} from "./mcpTools.js";
import { CANCEL_MCP_TASK_TOOL, GET_MCP_TASK_RESULT_TOOL } from "./McpTaskNotice.js";

export type McpSourceDeps = Pick<
  App,
  "config" | "settings" | "assets" | "mcp" | "clock" | "log" | "translator"
>;

export function mcpSource(app: McpSourceDeps): Source {
  return new McpSource(app);
}

class McpSource implements Source {
  readonly id = "mcp";

  private readonly servers = new Map<string, readonly McpConnectable[]>();

  constructor(private readonly app: McpSourceDeps) {}

  async discover(cwd: string): Promise<void> {
    const mcp = serviceOf(this.app, "mcp");
    const { config, connections } = mcp;
    const available = await config.servers(cwd);

    const stale = staleMcpConnections(this.servers.get(cwd) ?? [], available);
    this.servers.set(cwd, available);
    if (stale.length === 0) return;
    await Promise.all(stale.map((name) => connections.disconnect(cwd, name)));

    this.app.log.warn(
      `[mcp] Dropped ${stale.length} connection(s) in "${cwd}": ${stale.join(", ")}`,
    );
  }

  candidates(ctx: { cwd: string; model: ModelDeclaration }): Candidates {
    const available = this.listIn(ctx.cwd);
    return [
      ...available.map((server) => ({
        name: server.id,
        dimension: "mcps" as const,
        tool: () => new LoadMcpTool(this.app, [server]),
      })),
      {
        name: LOAD_MCP_TOOL,
        dimension: "tools" as const,
        tool: () => new LoadMcpTool(this.app, []),
      },
      {
        name: CALL_MCP_TOOL,
        dimension: "tools" as const,
        tool: () => new CallMcpTool(this.app, []),

        requires: "assets",
      },
      {
        name: READ_MCP_RESOURCE_TOOL,
        dimension: "tools" as const,
        tool: () => new ReadMcpResourceTool(this.app, []),

        requires: "assets",
      },
      {
        name: GET_MCP_TASK_RESULT_TOOL,
        dimension: "tools" as const,
        tool: () => new GetMcpTaskResultTool(this.app, []),

        requires: "assets",
      },
      {
        name: CANCEL_MCP_TASK_TOOL,
        dimension: "tools" as const,
        tool: () => new CancelMcpTaskTool(this.app, []),
      },
    ];
  }

  instantiate(ctx: {
    cwd: string;
    model: ModelDeclaration;
    allowed: Permissions;
    names: readonly string[];
  }): readonly Tool[] {
    const available = this.listIn(ctx.cwd);
    const allowedMcps = available.filter((server) => ctx.names.includes(server.id));

    const tools: Tool[] = [];
    const allowedIds = allowedMcps.map((server) => server.id);
    if (ctx.names.includes(LOAD_MCP_TOOL)) tools.push(new LoadMcpTool(this.app, allowedMcps));
    if (ctx.names.includes(CALL_MCP_TOOL)) tools.push(new CallMcpTool(this.app, allowedIds));
    if (ctx.names.includes(READ_MCP_RESOURCE_TOOL)) {
      tools.push(new ReadMcpResourceTool(this.app, allowedIds));
    }
    if (ctx.names.includes(GET_MCP_TASK_RESULT_TOOL)) {
      tools.push(new GetMcpTaskResultTool(this.app, allowedIds));
    }
    if (ctx.names.includes(CANCEL_MCP_TASK_TOOL)) {
      tools.push(new CancelMcpTaskTool(this.app, allowedIds));
    }
    return tools;
  }

  private listIn(cwd: string): readonly McpConnectable[] {
    return this.servers.get(cwd) ?? [];
  }
}

function staleMcpConnections(
  previous: readonly McpConnectable[],
  discovered: readonly McpConnectable[],
): string[] {
  const nextById = new Map(discovered.map((config) => [config.id, config]));
  const stale: string[] = [];
  for (const before of previous) {
    const after = nextById.get(before.id);
    if (after === undefined || definitionFingerprint(before) !== definitionFingerprint(after)) {
      stale.push(before.id);
    }
  }
  return stale;
}

function definitionFingerprint(config: McpConnectable): string {
  const { id: _id, description: _description, ...definition } = config;
  return canonicalJson(definition);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
