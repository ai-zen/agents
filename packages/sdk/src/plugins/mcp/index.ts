/**
 * MCP 模块的插件入口（`TRD.md` §6.1 / §9）。
 *
 * 模块表上这一格写着：`mcp` 提供 `app.mcp`、路由组 `mcp.*`、自带「连接表、任务表、能力来源」。所以这一颗
 * 装的是四样东西，四个口各一样：
 *
 * - `app.provide("mcp", …)`：根上那份服务（读作 `app.mcp`，`./Mcp.ts`），清单与连接表都在它身上，
 *   握手那一格（`host.initialize` 的 `modules`）报的就是这个名字；
 * - `app.routes.register(mcpProcedures, mcpHandlers(app))`：`config.mcp.list` / `.update` / `.delete`
 *   进**模块表**（§10：它们不在核心表里）。名字、入参、出参一格没改（旧版线上就挂在 `config.` 下面）；
 *   不装这一颗，这三条名字与 `app.mcp` 就真的不存在，核心表上一个模块名都没有（§9 末句）；
 * - `app.sources.register(mcpSource(app))`：五层 `mcp.json` 里那些服务器作为**能力来源**（`§5.1`）。
 *   它是这一模块自带的东西（`§9` 的表格：`mcp` 自带「连接表、任务表、能力来源」）—— 不拆成第二颗插件：
 *   拆开唯一的产出是「有服务、没来源」这种谁也没要过的宿主，而 `§16` 明写不为「将来可能有用」留结构。
 *   次序仍是产品次序（`Sources` 去重是后注册者胜，账 5.15）：这一颗在清单里的位置就是来源的位置。
 * - `app.on("workspace.refreshed", …)`：项目刷新之后，盘上那三层 `mcp.json` 由这一模块自己重读（
 *   {@link Mcp.refresh}）。这就是 `§6.1` 的 `on` 那一口 —— 观察一件已经发生的事，不新开口、
 *   不往 `Plugin` 里添格子。核心把「这个项目刷新了」说出来（`workspace/reload.ts` 发的那一条事实），
 *   谁来听、听完读什么，是听的人自己的事：核心不按名字找模块（§9 末句）。
 *   连接表那边不用另写一份：哪些条目该断由这一模块自己那条来源（`McpSource.discover`）对账，
 *   它已经把断掉的那几条记成一行日志。
 *
 * 收尾不在 `install` 里：服务上有 `close()`，`App.stop()` 的最后一步（`Modules.close()`）会等它跑完
 * —— 核心不认识 `mcp` 这个名字，它只认得「服务上写着 `close()`」这一格（§9 末句）。
 *
 * 次序：服务先造好，`provide` 与那三条过程的实现用的是**同一个对象**。两处各造一份就是两张连接表
 * （理由写在 `./Mcp.ts` 文件头最后一段）。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { mcpHandlers, mcpProcedures } from "./procedures.js";
import { mcpSource } from "./McpSource.js";
import { MCP_MODULE, Mcp } from "./Mcp.js";

export { MCP_MODULE, Mcp } from "./Mcp.js";
export type { McpDeps } from "./Mcp.js";

export const mcp: Plugin = {
  id: "mcp",
  install(app: App): void {
    const service = new Mcp(app);
    // 挂模块：读作 `app.mcp`。交回的就是上面那一个对象（`provide` 只把它记进模块表并挂到根上）
    app.provide(MCP_MODULE, () => service);
    // 表与实现一起登记：`listen` 那一处会把实现并进核心实现表（`server/trpc.ts`），重名在装配期抛
    app.routes.register(mcpProcedures, mcpHandlers(app));
    // 能力来源：这一模块自带的那一条（`§9` 的表格）。它读的是上面那个服务手上的清单与连接表
    app.sources.register(mcpSource(app));
    // 刷新之后重读自己那几份：`§6.1` 的 `on` 那一口，核心只把「这个项目刷新了」说出来，
    // 不按名字找这一模块（`§9` 末句）。那一句不 await 这一头（事件是同步派发的观察），
    // 所以 `refresh` 自己收口、不抛（见 `Mcp.refresh` 的注释）
    app.on("workspace.refreshed", (event) => {
      const cwd = event.cwd;
      // 缺了那一格就报一句、不做：拿一个空串或 `undefined` 当目录去拼路径，读的是别的目录的清单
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
