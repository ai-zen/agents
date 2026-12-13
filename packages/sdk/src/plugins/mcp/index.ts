/**
 * MCP：五层 `mcp.json` 里的服务器，装配上贡献两台入口工具（`load_mcp` / `call_mcp_tool`）与 `mcps` 维的候选。
 * 它与技能同一档（都要按目录读盘、发现时才连），而会话域那四把是必装的出厂能力、与盘上有什么无关。
 *
 * 一个插件只做一件事：把这一份来源登记到根上（`app.sources.register`）。来源的先后次序由宿主装插件的
 * 次序决定 —— 宿主的清单就是产品次序（`TRD.md` §5.3、§12）。
 *
 * 这里会出什么错：把这份登记搬回 `App` 的构造器里。那样「这台宿主有哪些来源」就不再是产品决定，
 * 而没有插件的宿主也会带着一堆它用不上的来源去读盘。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { mcpSource } from "../../mcp/McpSource.js";

export const mcpServers: Plugin = {
  id: "mcp",
  install(app: App): void {
    app.sources.register(mcpSource(app));
  },
};
