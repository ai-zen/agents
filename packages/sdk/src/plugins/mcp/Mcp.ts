import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import { McpConfig } from "./McpConfig.js";
import { McpConnections } from "./McpConnections.js";
import type { McpEntry, McpLayer, McpServer, McpWriteResult } from "./records.js";

export type McpDeps = Pick<
  App,
  "paths" | "versions" | "sessions" | "forms" | "log" | "workspaces" | "translator"
>;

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
        this.app.translator.t(
          "[mcp] 重新读取「{cwd}」的 MCP 列表失败：{why}；这个项目继续使用上一次的那一份",
          { cwd, why: describe(cause) },
        ),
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
  ): Promise<McpServer> {
    const cwd = cwdOf(this.app, workspaceId);
    accept(await this.config.save(cwd, scope, server));
    const entries = await this.config.layerEntries(cwd, scope);
    const saved = entries.find((entry) => entry.server.id === server.id);
    if (saved === undefined) throw new Error(`the MCP write left no server "${server.id}"`);
    return saved.server;
  }

  async removeServer(
    workspaceId: string,
    scope: McpLayer,
    serverId: string,
  ): Promise<{ changed: boolean }> {
    const cwd = cwdOf(this.app, workspaceId);
    accept(await this.config.remove(cwd, scope, serverId));
    return { changed: true };
  }
}

function cwdOf(app: Pick<App, "workspaces" | "translator">, workspaceId: string): string {
  const row = app.workspaces.row(workspaceId);
  if (row === undefined) {
    throw new HostError(
      "workspace-missing",
      app.translator.t("无法读取项目「{workspaceId}」的 MCP 配置：存储中没有该记录", {
        workspaceId,
      }),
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
      throw new HostError("mcp-layer-not-writable", result.message, {
        path: result.path,
        reason: result.reason,
      });
    case "not-found":
      throw new HostError("mcp-server-missing", result.message, {
        path: result.path,
        reason: result.reason,
      });
    case "unreadable":
      throw new HostError("mcp-config-unreadable", result.message, {
        path: result.path,
        reason: result.reason,
      });
  }
}
