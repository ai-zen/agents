import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { mcpRoutes } from "../trpc/routes/mcp.js";
import { mcpSource } from "./McpSource.js";
import { Mcp } from "./Mcp.js";

export { Mcp } from "./Mcp.js";
export type { ListedMcpServer, McpDeps } from "./Mcp.js";
export { mcpRoutes } from "../trpc/routes/mcp.js";

export class McpPlugin implements Plugin {
  readonly id = "mcp";

  async install(app: App): Promise<void> {
    const service = new Mcp(app);

    app.mcp = service;

    app.routes.push(mcpRoutes);

    app.sources.register(mcpSource(app));

    app.on("workspace.refreshed", (event) => {
      const cwd = event.cwd;

      if (typeof cwd !== "string") {
        app.log.warn(
          app.translator.t(
            'workspace.refreshed arrived without a "cwd": the MCP list was not read again',
          ),
        );
        return;
      }
      void service.refresh(cwd);
    });

    await service.start();
  }

  async uninstall(app: App): Promise<void> {
    await app.mcp.close();
  }
}
