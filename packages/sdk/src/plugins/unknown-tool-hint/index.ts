/**
 * 插件包：未知工具的引导（`onUnknownTool`）。
 *
 * 模型点名了一把不存在的工具时，内核自己只会回一句「没有找到对应的工具实现」—— 那句话对「打错名字」
 * 够用，对「这个目录里有 MCP，但那把工具被权限关掉了」就是把模型引向错误的方向：它会去改工具名，而这个
 * 目录里根本没有那把它想要的东西。这一颗按环境分三档回话（判据见 {@link hasMcpServers} 与
 * {@link CALL_MCP_TOOL}）：
 *
 * 1. 这个目录上配了 MCP，但 `call_mcp_tool` 不在这个 agent 的可用工具里 → 说清是**权限**的事；
 * 2. 配了 MCP，`call_mcp_tool` 也在 → 让它用 `call_mcp_tool`；
 * 3. 没配 MCP → 只说工具不存在（不要提 MCP：这里没有 MCP，提它就是噪声）。
 *
 * 三档都交回一句字符串，**没有任何一档交回 `undefined`**：`undefined` 会让内核回落到它那句中文的默认
 * 文案，而这三句是给模型读的 tool 结果（全仓工具结果一律英文），不该一半英文一半中文。这一档的接口
 * 因此是「装上就由它答完」，与守卫那种「只在越线时说话」的中间件不是同一种。
 *
 * 它只用一个口：`app.pipeline("unknownTool")`（`TRD.md` §6.1 的「干预」那一列）。不 `provide`、不
 * `routes.register`、不 `on` —— 它没有模块服务、没有线上过程，也不观察任何事实。装上之后
 * `app.modules.names()` 里没有它，这是对的（§9：模块是具名服务，它不提供任何服务）。
 *
 * 它要问的那一件事（这个目录有没有配 MCP）在 `mcp` 那一模块手上，而从根上取它的写法只有一处：
 * `app.module<Mcp>(MCP_MODULE)`（`TRD.md` §9：模块的类型由模块自己导出，核心只认这个容器）。这一颗
 * 不 `requires: ["mcp"]`：没装那一颗的宿主上「一条服务器都没有」是**事实**而不是缺依赖 —— 它照旧回
 * 第 3 档那句话，那一句在那种宿主上正是对的。
 *
 * 阶段名从 `keyof AgentHooks` 派生（`app/Pipelines.ts` 的 `StageName`：`onUnknownTool` →
 * `unknownTool`），中间件的入参就是内核那一档的上下文（`UnknownToolContext`），不必转型。
 */
import type { UnknownToolContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { CALL_MCP_TOOL } from "../../mcp/mcpTools.js";
import { MCP_MODULE, type Mcp } from "../mcp/Mcp.js";

/** 这一颗只有「按目录问一句 MCP 配了什么」这一个依赖，别的都从上下文里来 */
type UnknownToolHintDeps = Pick<App, "module">;

export const unknownToolHint: Plugin = {
  id: "unknown-tool-hint",
  install(app: App): void {
    app.pipeline("unknownTool").use(async (ctx: UnknownToolContext) => {
      // 这一点来到这儿就已经是「不存在」：内核按「工具在不在」二选一派发，一次调用只走一个钩子
      //（`onToolStart` 与 `onUnknownTool`），所以这里不必自己再判一次工具在不在
      const toolName = ctx.toolCall.function?.name ?? "unknown";
      // 有没有可用的 MCP 服务器：目录从 `ctx.agent.cwd` 取 —— 与工具拿到的那个 `cwd` 是同一个值
      const hasMcp = await hasMcpServers(app, ctx.agent.cwd);
      // `call_mcp_tool` 在不在，看内核交回来的那一份「此刻可用的工具」，**不自己读权限表**：
      // 权限那三道筛已经筛过了，这里再读一遍就是同一件事的第二份判据，两份迟早不一致
      const hasCallMcpTool = ctx.availableTools.some((tool) => tool.name === CALL_MCP_TOOL);

      if (hasMcp && !hasCallMcpTool) {
        return `Tool "${toolName}" does not exist. An MCP server is configured, but the ${CALL_MCP_TOOL} permission is disabled — adjust permissions if you need to use MCP tools.`;
      }
      if (hasMcp && hasCallMcpTool) {
        return `Tool "${toolName}" does not exist. To call MCP tools, use ${CALL_MCP_TOOL}.`;
      }
      return `Tool "${toolName}" does not exist.`;
    });
  },
};

/**
 * 这个目录上有没有**启用着的** MCP 服务器。
 *
 * 两件事各有一个「为什么不是另一种写法」：
 *
 * - **问的是「启用着的」，不是「有没有 mcp.json 这个文件」**：五层的文件路径恒有五条（`mcpFiles`），
 *   拿「文件存在」当判据等于恒真 —— 那样第 3 档永远到不了，而「引导模型去用 `call_mcp_tool`」只在
 *   真有服务器可用时才有意义。停用（`disabled: true`）的那一条仍在清单里、仍占着名字，但它不是一个
 *   能用的服务器，所以按 `disabled !== true` 筛。
 * - **配置读不出来时不由这一档负责**：这里一个 `try` 都不加，`entries()` 抛什么就往上抛什么
 *   （内核那一层会把钩子抛的错报成 `failed` 并按拒绝处置，不是静默放行）。今天它其实不抛 ——
 *   读不出来的那一层在 `mcp/discover.ts` 的 `readLayer` 里已经记了一句 stderr 之后当空层，于是
 *   「配置坏了」在这一档上看起来与「没配」相同，都回第 3 档。这一档只回答「工具为什么不在」，
 *   配置错误的去处是配置面自己的（`host.diagnostics`），不在这里造第二套判据。
 * - **模块没装时回 `false`**：这台宿主没有 `mcp` 那一颗，于是它一条服务器都没有 —— 那是事实，
 *   不是兜底（清单与连接表只有那一模块才有，§9）。
 */
async function hasMcpServers(app: UnknownToolHintDeps, cwd: string): Promise<boolean> {
  const mcp = app.module<Mcp>(MCP_MODULE);
  if (mcp === undefined) return false;
  const entries = await mcp.config.entries(cwd);
  // `disabled` 在 `McpEntry.server` 上（条目本身只有 `server` / `layer` / `path` 三格）
  return entries.some((entry) => entry.server.disabled !== true);
}
