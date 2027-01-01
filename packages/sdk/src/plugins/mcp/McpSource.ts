import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Permissions } from "../agents/Permissions.js";
import type { Candidates, Source } from "../workspace/Sources.js";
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
  "models" | "settings" | "assets" | "mcp" | "clock" | "log" | "translator"
>;

export function mcpSource(app: McpSourceDeps): Source {
  return new McpSource(app);
}

interface McpToolSpec {
  readonly name: string;
  readonly requires?: "assets";
  readonly create: (
    app: McpSourceDeps,
    allowedIds: readonly string[],
    allowedMcps: readonly McpConnectable[],
  ) => Tool;
}

const TOOL_SPECS: readonly McpToolSpec[] = [
  { name: LOAD_MCP_TOOL, create: (app, _ids, mcps) => new LoadMcpTool(app, mcps) },
  {
    name: CALL_MCP_TOOL,
    requires: "assets",
    create: (app, ids) => new CallMcpTool(app, ids),
  },
  {
    name: READ_MCP_RESOURCE_TOOL,
    requires: "assets",
    create: (app, ids) => new ReadMcpResourceTool(app, ids),
  },
  {
    name: GET_MCP_TASK_RESULT_TOOL,
    requires: "assets",
    create: (app, ids) => new GetMcpTaskResultTool(app, ids),
  },
  { name: CANCEL_MCP_TASK_TOOL, create: (app, ids) => new CancelMcpTaskTool(app, ids) },
];

class McpSource implements Source {
  readonly id = "mcp";

  private readonly servers = new Map<string, readonly McpConnectable[]>();

  constructor(private readonly app: McpSourceDeps) {}

  async discover(cwd: string): Promise<void> {
    const { config, connections } = this.app.mcp;
    const available = await config.servers(cwd);

    const stale = staleMcpConnections(this.servers.get(cwd) ?? [], available);
    this.servers.set(cwd, available);
    if (stale.length === 0) return;
    await Promise.all(stale.map((name) => connections.disconnect(cwd, name)));

    this.app.log.warn(
      `[mcp] Dropped ${stale.length} connection(s) in "${cwd}": ${stale.join(", ")}`,
    );
  }

  candidates(ctx: { cwd: string }): Candidates {
    const available = this.listIn(ctx.cwd);

    return [
      ...available.map((server) => ({
        name: server.id,
        dimension: "mcps" as const,
        tool: () => new LoadMcpTool(this.app, [server]),
      })),
      ...TOOL_SPECS.map((spec) => ({
        name: spec.name,
        dimension: "tools" as const,
        tool: () => spec.create(this.app, [], []),
        ...(spec.requires === undefined ? {} : { requires: spec.requires }),
      })),
    ];
  }

  instantiate(ctx: {
    cwd: string;
    model: ModelDeclaration;
    allowed: Permissions;
    names: readonly string[];
  }): readonly Tool[] {
    const allowedMcps = this.listIn(ctx.cwd).filter((server) => ctx.names.includes(server.id));
    const allowedIds = allowedMcps.map((server) => server.id);
    const tools: Tool[] = [];
    for (const spec of TOOL_SPECS) {
      if (ctx.names.includes(spec.name)) tools.push(spec.create(this.app, allowedIds, allowedMcps));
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
