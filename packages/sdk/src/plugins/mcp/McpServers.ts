/**
 * MCP 的来源那一颗（`TRD.md` §5.1）：五层 `mcp.json` 里的服务器装配上贡献 `mcps` 维的候选与五把工具
 * （`load_mcp` / `call_mcp_tool` / `read_mcp_resource` / `get_mcp_task_result` / `cancel_mcp_task`）。
 *
 * `id` 是 `mcp-servers` 而不是 `mcp`：装配期那两个名字不能撞，而 `mcp` 这个名字归模块那一颗
 * （`./index.ts` 的 `mcp`，它 `provide` 出 `app.mcp`）。插件 `id` 是装配期的账、不上线（`App.install`
 * 的说明），所以改这一格不影响任何一条线上契约。
 *
 * `requires: ["mcp"]` 是**真依赖**：这一颗做的事全在模块的服务上 —— 清单（`config.servers`）与连接
 * 的对账（`connections.disconnect`）都是 `Mcp` 身上的那两件。缺了它，候选一条都报不出来，而「一条都
 * 不报」在装配那一侧看起来与「这个目录没配 MCP」一模一样。所以装在装配期就核（`§6.1` 的 `requires`）。
 *
 * 次序：`Sources` 去重是后注册者胜，所以这一颗在清单里的位置仍按产品次序排（`ACCEPTANCE.md` 5.15
 * 的「内置最弱」）：它在出厂工具、用户工具、技能之后。
 *
 * 这里会出什么错：把两件并成一颗（`provide` 与 `sources.register` 写在同一个 `install` 里）。那样
 * 「这台宿主有没有 MCP 这个服务」与「这个目录里有哪些服务器」就再也分不开了 —— 只想要连接表与那三条
 * 配置过程的宿主（例如一个不装配工具的脚本宿主）也得把来源一起装上，而来源是多装一份就多读五份文件。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { mcpSource } from "../../mcp/McpSource.js";

export const mcpServers: Plugin = {
  id: "mcp-servers",
  requires: ["mcp"],
  install(app: App): void {
    app.sources.register(mcpSource(app));
  },
};
