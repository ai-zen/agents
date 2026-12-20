import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { McpConfig } from "./McpConfig.js";
import { McpConnections } from "./McpConnections.js";

export const MCP_MODULE = "mcp";

export type McpDeps = Pick<App, "paths" | "versions" | "sessions" | "forms" | "log">;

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

  static of(app: Pick<App, "module">): Mcp {
    const service = app.module<Mcp>(MCP_MODULE);
    if (service === undefined) {
      throw new Error("根上没有 app.mcp：mcp 这一模块没挂上，拿不到它那一份服务");
    }
    return service;
  }
}
