import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { mcpRoutes } from "../trpc/routes/mcp.js";
import { mcpSource } from "./McpSource.js";
import { MCP_MODULE, Mcp } from "./Mcp.js";

export { MCP_MODULE, Mcp } from "./Mcp.js";
export type { ListedMcpServer, McpDeps } from "./Mcp.js";
export { mcpRoutes } from "../trpc/routes/mcp.js";

export const mcp: Plugin = {
  id: "mcp",
  install(app: App): void {
    const service = new Mcp(app);

    app.provide(MCP_MODULE, () => service);

    app.routes.push(mcpRoutes);

    app.sources.register(mcpSource(app));

    app.on("workspace.refreshed", (event) => {
      const cwd = event.cwd;

      if (typeof cwd !== "string") {
        app.log.warn(
          'workspace.refreshed arrived without a "cwd": the MCP list was not read again',
        );
        return;
      }
      void service.refresh(cwd);
    });
  },
};
