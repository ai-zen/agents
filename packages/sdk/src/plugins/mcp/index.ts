/**
 * MCP 模块的插件入口（`TRD.md` §6.1 / §9）。
 *
 * 模块表上这一格写着：`mcp` 提供 `app.mcp`、路由组 `mcp.*`、自带「连接表、任务表、能力来源」。所以这一颗
 * 装的是三样东西，三个口各一样：
 *
 * - `app.provide("mcp", …)`：根上那份服务（读作 `app.mcp`，`./Mcp.ts`），清单与连接表都在它身上，
 *   握手那一格（`host.initialize` 的 `modules`）报的就是这个名字；
 * - `app.routes.register(mcpProcedures, mcpHandlers(app))`：`config.mcp.list` / `.update` / `.delete`
 *   进**模块表**（§10：它们不在核心表里）。名字、入参、出参一格没改（旧版线上就挂在 `config.` 下面）；
 *   不装这一颗，这三条名字与 `app.mcp` 就真的不存在，核心表上一个模块名都没有（§9 末句）；
 * - 「能力来源」不在这一颗里：它由同目录的 `./McpServers.ts`（`mcpServers`，`id: "mcp-servers"`）登记，
 *   那一颗 `requires: ["mcp"]`。两颗分开是因为它们答的不是同一个问题 —— 模块是「这台宿主有没有 MCP
 *   这个服务」，来源是「这个目录里配了哪几台服务器、报几把工具」。装不装来源，`app.mcp` 都在。
 *
 * 收尾不在 `install` 里：服务上有 `close()`，`App.stop()` 的最后一步（`Modules.close()`）会等它跑完
 * —— 核心不认识 `mcp` 这个名字，它只认得「服务上写着 `close()`」这一格（§9 末句）。
 *
 * 次序：服务先造好，`provide` 与那三条过程的实现用的是**同一个对象**。两处各造一份就是两张连接表
 * （理由写在 `./Mcp.ts` 文件头最后一段）。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { mcpHandlers, mcpProcedures } from "../../mcp/procedures.js";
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
    // 表与实现一起登记：`listen` 那一处会把实现并进核心实现表（`server/trpc.ts`），重名在装配期抛
    app.routes.register(mcpProcedures, mcpHandlers(app));
  },
};
