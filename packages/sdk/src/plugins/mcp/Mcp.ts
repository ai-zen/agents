import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import { McpConfig } from "./McpConfig.js";
import { McpConnections } from "./McpConnections.js";
import type { McpEntry, McpLayer, McpServer, McpWriteResult } from "./records.js";

export const MCP_MODULE = "mcp";

export type McpDeps = Pick<App, "paths" | "versions" | "sessions" | "forms" | "log" | "workspaces">;

export interface ListedMcpServer {
  readonly scope: McpLayer;
  readonly server: McpServer;
}

export class Mcp {
  readonly config: McpConfig;

  readonly connections: McpConnections;

  constructor(private readonly app: McpDeps) {
    this.config = new McpConfig(app);
    this.connections = new McpConnections(app);
  }

  async start(): Promise<void> {
    await this.config.reload();
  }

  async refresh(cwd: string): Promise<void> {
    try {
      await this.config.reload(cwd);
    } catch (cause) {
      this.app.log.warn(
        `[mcp] Reloading the MCP list for "${cwd}" failed: ${describe(cause)}; this project keeps running on the previous one`,
      );
    }
  }

  async close(): Promise<void> {
    await this.connections.disconnectAll();
  }

  async listServers(workspaceId: string): Promise<ListedMcpServer[]> {
    const cwd = cwdOf(this.app, workspaceId);
    return listed(await this.config.entries(cwd));
  }

  async saveServer(
    workspaceId: string,
    scope: McpLayer,
    server: McpServer,
  ): Promise<ListedMcpServer[]> {
    const cwd = cwdOf(this.app, workspaceId);
    accept(await this.config.save(cwd, scope, server));
    return listed(await this.config.entries(cwd));
  }

  async removeServer(
    workspaceId: string,
    scope: McpLayer,
    name: string,
  ): Promise<ListedMcpServer[]> {
    const cwd = cwdOf(this.app, workspaceId);
    accept(await this.config.remove(cwd, scope, name));
    return listed(await this.config.entries(cwd));
  }

  static of(app: Pick<App, "module">): Mcp {
    const service = app.module<Mcp>(MCP_MODULE);
    if (service === undefined) {
      throw new Error("根上没有 app.mcp：mcp 这一模块没挂上，拿不到它那一份服务");
    }
    return service;
  }
}

function cwdOf(app: Pick<App, "workspaces">, workspaceId: string): string {
  const row = app.workspaces.row(workspaceId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "workspace-missing",
      `读不出项目「${workspaceId}」的 MCP 配置：库上没有这一行`,
      { entity: "workspace", workspaceId },
    );
  }
  return row.cwd;
}

function listed(entries: readonly McpEntry[]): ListedMcpServer[] {
  return entries.map((entry) => ({ scope: entry.layer, server: entry.server }));
}

function accept(result: McpWriteResult): void {
  if (result.ok) return;
  switch (result.reason) {
    case "not-writable":
      throw new HostError("unsupported", "mcp-layer-not-writable", result.message, {
        path: result.path,
        reason: result.reason,
      });
    case "not-found":
      throw new HostError("not-found", "mcp-server-missing", result.message, {
        path: result.path,
        reason: result.reason,
      });
    case "unreadable":
      throw new HostError("invalid-params", "mcp-config-unreadable", result.message, {
        path: result.path,
        reason: result.reason,
      });
  }
}
