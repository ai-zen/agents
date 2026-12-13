/**
 * MCP 模块的插件入口（`TRD.md` §6.1 / §9）。
 *
 * 模块表上这一格写着：`mcp` 提供 `app.mcp`、路由组 `mcp.*`、自带「连接表、任务表、能力来源」。这一笔先落
 * 第一件 —— `app.provide("mcp", …)`：根上那份服务（读作 `app.mcp`，`./Mcp.ts`），清单与连接表都在它
 * 身上，握手那一格（`host.initialize` 的 `modules`）报的就是这个名字。`config.mcp.*` 那三条过程这一笔
 * 仍在核心表里（`api/coreProcedures.ts`），下一笔把它们搬进模块表（`app.routes.register`）。
 *
 * 「能力来源」不在这一颗里：它由同目录的 `./McpServers.ts`（`mcpServers`，`id: "mcp-servers"`）登记，
 * 那一颗 `requires: ["mcp"]`。两颗分开是因为它们答的不是同一个问题 —— 模块是「这台宿主有没有 MCP
 * 这个服务」，来源是「这个目录里配了哪几台服务器、报几把工具」。装不装来源，`app.mcp` 都在。
 *
 * 收尾不在 `install` 里：服务上有 `close()`，`App.stop()` 的最后一步（`Modules.close()`）会等它跑完
 * —— 核心不认识 `mcp` 这个名字，它只认得「服务上写着 `close()`」这一格（§9 末句）。
 *
 * 次序：服务先造好，挂上去的那一个与用它的那几处拿到的是**同一个对象**。两处各造一份就是两张连接表
 * （理由写在 `./Mcp.ts` 文件头最后一段）。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { MCP_MODULE, Mcp } from "./Mcp.js";

export { MCP_MODULE, Mcp } from "./Mcp.js";
export type { McpDeps } from "./Mcp.js";
export { mcpServers } from "./McpServers.js";

export const mcp: Plugin = {
  id: "mcp",
  install(app: App): void {
    const service = new Mcp(app);
    // 挂模块：读作 `app.mcp`。交回的就是上面那一个对象（`provide` 只把它记进模块表并挂到根上）
    app.provide(MCP_MODULE, () => service);
  },
};
