import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import { McpConfig } from "./McpConfig.js";
import { McpConnections, type McpConnectionState } from "./McpConnections.js";
import type { McpEntry, McpLayer, McpServer, McpWriteResult } from "./records.js";

export type McpDeps = Pick<
  App,
  "paths" | "versions" | "sessions" | "forms" | "log" | "workspaces" | "translator"
>;

export interface ListedMcpServer {
  readonly scope: McpLayer;
  readonly server: McpServer;
}

export interface ListedMcpState extends ListedMcpServer {
  readonly state: McpConnectionState;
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

  async listServers(workspace_id: string): Promise<ListedMcpServer[]> {
    const cwd = await cwdOf(this.app, workspace_id);
    return listed(await this.config.entries(cwd));
  }

  async serverStates(workspace_id: string): Promise<ListedMcpState[]> {
    const cwd = await cwdOf(this.app, workspace_id);
    const entries = await this.config.entries(cwd);
    return entries.map((entry) => ({
      scope: entry.layer,
      server: entry.server,
      state: this.connections.state(cwd, entry.server.id),
    }));
  }

  async testServer(
    workspace_id: string,
    server_id: string,
  ): Promise<{ tools: number; resources: number; skills: number }> {
    const cwd = await cwdOf(this.app, workspace_id);
    const entries = await this.config.entries(cwd);
    const entry = entries.find((item) => item.server.id === server_id);
    if (entry === undefined) {
      throw new HostError(
        "mcp-server-missing",
        this.app.translator.t("没有名为「{server_id}」的 MCP 服务器", { server_id }),
        { entity: "mcp_server", server_id },
      );
    }
    if (entry.server.disabled === true) {
      throw new HostError(
        "mcp-server-disabled",
        this.app.translator.t("MCP 服务器「{server_id}」已禁用", { server_id }),
        { entity: "mcp_server", server_id },
      );
    }
    if (entry.server.transport === undefined) {
      throw new HostError(
        "mcp-transport-missing",
        this.app.translator.t("MCP 服务器「{server_id}」没有配置传输方式", { server_id }),
        { entity: "mcp_server", server_id },
      );
    }
    try {
      const manifest = await this.connections.connect(cwd, {
        ...entry.server,
        transport: entry.server.transport,
      });
      return {
        tools: manifest.tools.length,
        resources: manifest.resources.length,
        skills: manifest.skills.length,
      };
    } catch (cause) {
      throw new HostError(
        "mcp-connect-failed",
        this.app.translator.t("连接 MCP 服务器「{server_id}」失败：{why}", {
          server_id,
          why: describe(cause),
        }),
        { entity: "mcp_server", server_id },
      );
    }
  }

  async saveServer(workspace_id: string, scope: McpLayer, server: McpServer): Promise<McpServer> {
    const cwd = await cwdOf(this.app, workspace_id);
    accept(await this.config.save(cwd, scope, server));
    const entries = await this.config.layerEntries(cwd, scope);
    const saved = entries.find((entry) => entry.server.id === server.id);
    if (saved === undefined) throw new Error(`the MCP write left no server "${server.id}"`);
    return saved.server;
  }

  async removeServer(
    workspace_id: string,
    scope: McpLayer,
    server_id: string,
  ): Promise<{ changed: boolean }> {
    const cwd = await cwdOf(this.app, workspace_id);
    accept(await this.config.remove(cwd, scope, server_id));
    return { changed: true };
  }
}

async function cwdOf(
  app: Pick<App, "workspaces" | "translator">,
  workspace_id: string,
): Promise<string> {
  const row = await app.workspaces.row(workspace_id);
  if (row === undefined) {
    throw new HostError(
      "workspace-missing",
      app.translator.t("无法读取项目「{workspace_id}」的 MCP 配置：存储中没有该记录", {
        workspace_id,
      }),
      { entity: "workspace", workspace_id },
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
