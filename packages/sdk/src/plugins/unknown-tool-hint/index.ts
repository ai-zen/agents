/**
 * 插件包：未知工具的引导（`onUnknownTool`）。
 *
 * 模型点名了一把不存在的工具时，内核自己只会回一句「没有找到对应的工具实现」—— 那句话对「打错名字」
 * 够用，对「这个目录里有 MCP，但那把工具被权限关掉了」就是把模型引向错误的方向：它会去改工具名，而这个
 * 目录里根本没有那把它想要的东西。这一颗按环境分三档回话（判据见 {@link hasMcpServers} 与
 * {@link CALL_MCP_TOOL}）：
 *
 * 1. 这个目录上配了 MCP，但 `call_mcp_tool` 不在这个 agent 的可用工具里 → 说清是**权限**的事；
 * 2. 配了 MCP，`call_mcp_tool` 也在 → 让它用 `call_mcp_tool`（顺带一句：`mcp__<server>__<method>`
 *    这个名字形式也接得下来，见下面那一支）；
 * 3. 没配 MCP → 只说工具不存在（不要提 MCP：这里没有 MCP，提它就是噪声）。
 *
 * 三档都交回一句字符串，**没有任何一档交回 `undefined`**：`undefined` 会让内核回落到它那句中文的默认
 * 文案，而这三句是给模型读的 tool 结果（全仓工具结果一律英文），不该一半英文一半中文。这一档的接口
 * 因此是「装上就由它答完」，与守卫那种「只在越线时说话」的中间件不是同一种。
 *
 * ## 别名那一支：`mcp__<server>__<method>`
 *
 * 名字以 `mcp__` 起头的**在那一档之前**就转走（{@link aliasedCall}）：模型直接点名一台服务器上的一个
 * 方法，落成对它的一次真实调用。**工具定义一个字都不改** —— 清单里仍然没有每台服务器的方法，系统只是
 * 对这类「未定义」的名字给出响应（`dev-docs/ledger/TODO.md` 第一节第 6 条；裁定与施工单在
 * `.ai-zen/pm-reports/mcp-alias-plan.md`）。三个理由说明了它为什么长在这一颗上：
 *
 * - **拦在这一层**：内核按「工具在不在」二选一派发，不存在的那一类只有 `onUnknownTool` 这一个口
 *   （`packages/core/src/Agent.ts:1773`）；这一档拿得到 `toolCall` / `availableTools` / `agent`，
 *   交回一句字符串就是给模型的 tool 结果；
 * - **参数不本地校验**：与 `call_mcp_tool` 同一口径（它也是把 `arguments` 原样递给服务器，由服务器
 *   按自己那份 JSON Schema 判）—— 在别名这一层再判一遍是同一件事的第二份判据，而且清单会过期；
 * - **权限与 `call_mcp_tool` 共用一套**：`tools` 维要有 `call_mcp_tool` **且** `mcps` 维放行那一台
 *   服务器，任一不满足就回一句说清是哪一维挡的。漏掉 `mcps` 维就有一个洞：`deny: {mcps: [...]}`
 *   关掉的服务器还能从这条别名走进去。
 *
 * 真正的那一次调用**不在这里另写一遍**：`availableTools` 里那一把 `call_mcp_tool` 就是装配交出来的
 * 那一份（连白名单都在它身上），把 `{server, tool, arguments}` 交给它 —— 结果、媒体映射、输出保护、
 * 任务桥、elicitation 挂在谁名下，全都是它那一条路。
 *
 * 它只用一个口：`app.pipeline("unknownTool")`（`TRD.md` §6.1 的「干预」那一列）。不 `provide`、不
 * `routes.register`、不 `on` —— 它没有模块服务、没有线上过程，也不观察任何事实。装上之后
 * `app.modules.names()` 里没有它，这是对的（§9：模块是具名服务，它不提供任何服务）。
 *
 * 它要问的那一件事（这个目录有没有配 MCP）在 `mcp` 那一模块手上，而从根上取它的写法只有一处：
 * `app.module<Mcp>(MCP_MODULE)`（`TRD.md` §9：模块的类型由模块自己导出，核心只认这个容器）。这一颗
 * 不 `requires: ["mcp"]`：没装那一颗的宿主上「一条服务器都没有」是**事实**而不是缺依赖 —— 它照旧回
 * 第 3 档那句话，那一句在那种宿主上正是对的（`mcp__` 前缀那一路也一样：没有服务器，报的就是没有）。
 *
 * 阶段名从 `keyof AgentHooks` 派生（`app/Pipelines.ts` 的 `StageName`：`onUnknownTool` →
 * `unknownTool`），中间件的入参就是内核那一档的上下文（`UnknownToolContext`），不必转型。
 */
import { Message, ToolCallContext } from "@ai-zen/agents-core";
import type { Tool, UnknownToolContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { describe } from "../../app/document.js";
import { DENY_ALL, verdictOf } from "../../modules/definition/Permissions.js";
import { CALL_MCP_TOOL } from "../mcp/mcpTools.js";
import { MCP_MODULE, Mcp } from "../mcp/Mcp.js";
import type { McpConnectable } from "../mcp/records.js";

/** 别名调用那个名字形式的前缀（`mcp__<server>__<method>`） */
const ALIAS_PREFIX = "mcp__";

/** 服务器名与方法名之间那一格（也是把一段名字切成两半的地方） */
const ALIAS_SEPARATOR = "__";

/**
 * 这一颗要的那几格：按目录问一句 MCP 配了什么（`module`），以及 `mcps` 维那一问要的那一段会话与它
 * 名下那条定义（`sessions` / `definitions`）。别的都从上下文里来。
 */
type UnknownToolHintDeps = Pick<App, "module" | "sessions" | "definitions">;

export const unknownToolHint: Plugin = {
  id: "unknown-tool-hint",
  install(app: App): void {
    app.pipeline("unknownTool").use(async (ctx: UnknownToolContext) => {
      // 这一点来到这儿就已经是「不存在」：内核按「工具在不在」二选一派发，一次调用只走一个钩子
      //（`onToolStart` 与 `onUnknownTool`），所以这里不必自己再判一次工具在不在
      const toolName = ctx.toolCall.function?.name ?? "unknown";

      // `mcp__<server>__<method>`：不是「打错名字」，是另一种点名方式，走别名那一支（在下面三档之前）
      if (toolName.startsWith(ALIAS_PREFIX)) return await aliasedCall(app, ctx, toolName);

      // 有没有可用的 MCP 服务器：目录从 `ctx.agent.cwd` 取 —— 与工具拿到的那个 `cwd` 是同一个值
      const hasMcp = await hasMcpServers(app, ctx.agent.cwd);
      // `call_mcp_tool` 在不在，看内核交回来的那一份「此刻可用的工具」，**不自己读权限表**：
      // 权限那三道筛已经筛过了，这里再读一遍就是同一件事的第二份判据，两份迟早不一致
      const hasCallMcpTool = ctx.availableTools.some((tool) => tool.name === CALL_MCP_TOOL);

      if (hasMcp && !hasCallMcpTool) {
        return `Tool "${toolName}" does not exist. An MCP server is configured, but the ${CALL_MCP_TOOL} permission is disabled — adjust permissions if you need to use MCP tools.`;
      }
      if (hasMcp && hasCallMcpTool) {
        return `Tool "${toolName}" does not exist. To call MCP tools, use ${CALL_MCP_TOOL}, or name the tool as "${ALIAS_PREFIX}<server>${ALIAS_SEPARATOR}<method>".`;
      }
      return `Tool "${toolName}" does not exist.`;
    });
  },
};

/**
 * 别名那一支：把 `mcp__<server>__<method>` 落成对那台服务器的一次调用，交回它那一句结果。
 *
 * 判的次序是有讲究的（次序错了就有洞）：**先解析出那一台**（对不上就是「没有这个名字的服务器」），
 * 再判**两维权限**（任一维挡着就到此为止 —— 不许先把方法清单列给一个没被放行的模型看，那是披露），
 * 才去连、才去看清单里有没有这个方法。
 *
 * 看清单（第 ④ 步）不是「参数校验」的第二份：清单是服务器自己说的话，问它「这个方法在不在」是
 * 把「服务器没有这个方法」与「服务器的这个调用失败了」分成两句不同的回答（裁定③）。
 *
 * 这里会出什么错：先判方法、后判权限。那样被 `mcps` 维拒掉的那一台，它的方法清单已经列在回话里了
 * —— 「拒绝即切断披露通道」那条口径（`plugins/mcp/McpSource.ts` 文件头）就白立了。
 */
async function aliasedCall(
  app: UnknownToolHintDeps,
  ctx: UnknownToolContext,
  toolName: string,
): Promise<string> {
  const cwd = ctx.agent.cwd;
  const mcp = app.module<Mcp>(MCP_MODULE);
  // 这台宿主没装 `mcp` 那一颗 = 一台服务器都没有：那是事实，不是缺依赖（与 {@link hasMcpServers} 同一条）
  if (mcp === undefined) return noSuchServer(toolName, []);
  // 「已知服务器」＝这个目录上配着、启用着的那几台：报错那句要列它，解析也按它切
  const servers = await mcp.config.servers(cwd);
  const known = servers.map((entry) => entry.id);

  const parsed = aliasIn(toolName, servers);
  if (parsed === undefined) return noSuchServer(toolName, known);
  const { server, method } = parsed;

  // ① `tools` 维：`call_mcp_tool` 在不在 —— 与上面那三档同一个判据（内核交回来的那一份可用工具），
  //    那一把也就是下面真正被调的那一把
  const callTool = ctx.availableTools.find((tool) => tool.name === CALL_MCP_TOOL);
  if (callTool === undefined) {
    return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: the "tools" permission does not allow "${CALL_MCP_TOOL}" — adjust permissions if you need to use MCP tools.`;
  }

  // ② `mcps` 维：这一台在这一段会话里放不放行（{@link allowsServer}）
  if (!allowsServer(app, ctx.agent.sessionId, server.id)) {
    return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: the "mcps" permission does not allow the MCP server "${server.id}".`;
  }

  // ③ 清单：与 `load_mcp` 同一处（`McpConnections`）。没连着就现连 —— 别名这条路不要求模型先
  //    `load_mcp`（那是 `call_mcp_tool` 那一把自己的规矩，这里一个字都不改它）
  let manifest = mcp.connections.manifestOf(cwd, server.id);
  if (manifest === undefined) {
    try {
      manifest = await mcp.connections.connect(cwd, server);
    } catch (cause) {
      return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: connecting to MCP server "${server.id}" failed: ${describe(cause)}`;
    }
  }
  if (manifest.tools.every((tool) => tool.name !== method)) {
    const methods = manifest.tools.map((tool) => tool.name).join(", ") || "(none)";
    return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: MCP server "${server.id}" does not have a method named "${method}". Methods: ${methods}.`;
  }

  // ④ 真的调一次：交的是装配出来的那一把 `call_mcp_tool`，参数是模型给的那一串（不本地校验，
  //    服务器按它自己那份 schema 判）
  const result = await callTool.call(
    { server: server.id, tool: method, arguments: ctx.toolCall.function?.arguments ?? "" },
    nestedContextOf(ctx, callTool),
  );
  // 这一档交回去的只能是一个字符串（`HookResult`），带媒体的那一种结果（内容块数组）落不下来
  return typeof result === "string"
    ? result
    : `Tool "${toolName}" does not exist. Cannot hand back the result of "${server.id}.${method}" here: it carries media blocks, which this alias form cannot return — call ${CALL_MCP_TOOL} instead.`;
}

/**
 * `mcp__<server>__<method>` → 「哪一台、它的哪个方法」；一条服务器都对不上就是 `undefined`。
 *
 * 解析规则（逐个字照裁定写，否则有歧义）：名字以 `mcp__` 起头；剩下那一段从左边拿**已知服务器名**做
 * **最长前缀**匹配（服务器名里含 `__` 也认得出、多台命中取最长）；剩下的整段算方法名（方法名里可以
 * 再有 `__`）。
 *
 * 前缀必须到 `__` 为止：`mcp__docsX__y` 里的 `docs` 不是「一台叫 docs 的服务器加一个叫 X… 的方法」
 * 那个读法 —— `docsX` 若不在已知清单里，正确答案是「没有这个名字的服务器」，而不是「服务器 docs 没有
 * X… 这个方法」（后者会把模型引去改方法名，而它要的那台服务器根本不在这儿）。
 */
function aliasIn(
  toolName: string,
  servers: readonly McpConnectable[],
): { readonly server: McpConnectable; readonly method: string } | undefined {
  const tail = toolName.slice(ALIAS_PREFIX.length);
  const matched = servers
    .filter((entry) => tail.startsWith(`${entry.id}${ALIAS_SEPARATOR}`))
    // 最长的那一台先说话：`legacy` 与 `legacy__two` 同时在场时，`mcp__legacy__two__quiet` 是后者的
    .sort((left, right) => right.id.length - left.id.length)[0];
  if (matched === undefined) return undefined;
  return {
    server: matched,
    method: tail.slice(matched.id.length + ALIAS_SEPARATOR.length),
  };
}

/** 对不上任何一台服务器的那一句：已知的那几台列在后面（一台都没有时是 `(none)`） */
function noSuchServer(toolName: string, known: readonly string[]): string {
  const tail = toolName.slice(ALIAS_PREFIX.length);
  return `Tool "${toolName}" does not exist. Cannot call it as an MCP alias: no MCP server name starts "${tail}". Known servers: ${known.join(", ") || "(none)"}.`;
}

/**
 * 这一台服务器在这一段会话的 `mcps` 维放不放行。
 *
 * 判据与 `call_mcp_tool` 用的是**同一个实现**（`definition/Permissions.ts` 的 `verdictOf`），不另立一张
 * 「哪些服务器能用」的表：装配时各来源拿到的那一份放行名单就是按它算的
 * （`workspace/Assembly.ts` 的 `perDimension`），两份判据迟早会说出两种话。
 *
 * 这一段名下那条定义从 `definitions` 现读 —— `Sessions.assemblyRequest` 取的也是这一格
 * （`definition?.permissions ?? DENY_ALL`）；认不出这一段（没有 `sessionId`）、行不在、定义不在，都
 * 按 `DENY_ALL` 判：一段没有助手的会话不该带着别人的能力（与 `assemblyRequest` 同一个答案）。
 *
 * 这里会出什么错：拿 `load_mcp` 参数里那个枚举代替这一问。那一格只在 `load_mcp` 这一把工具被放行时
 * 才在手上 —— 客户端写 `deny: {tools: ["load_mcp"]}`（切断披露通道、仍允许 `call_mcp_tool`）是完全
 * 正当的一份配置，那一路会让别名调用读不到自己的权限判据。
 */
function allowsServer(
  app: UnknownToolHintDeps,
  sessionId: string | undefined,
  server: string,
): boolean {
  const row = sessionId === undefined ? undefined : app.sessions.row(sessionId);
  const permissions =
    row === undefined ? DENY_ALL : (app.definitions.get(row.agentId)?.permissions ?? DENY_ALL);
  return verdictOf(permissions, "mcps", server) === undefined;
}

/**
 * 调那一次 `call_mcp_tool` 时要的那一份上下文。
 *
 * 这一档钩子交下来的是 `UnknownToolContext`（`toolCall` / `availableTools` / `agent`），而被调的
 * 那一把工具要的是 `ToolCallContext`。内核在 `runOneTool` 里填的那几格照同一份填：
 * `agent` 原样、`cwd` 与 `sessionId` 从它上面读（`ToolCallContext.cwd` 本来就是执行体的 `cwd`）、
 * `tool_call` 是模型这一次的调用、`tool` 是把它接住的那一把 `call_mcp_tool`。
 *
 * 两格是这里没有的，各自说清为什么：
 *
 * - **`resultMessage`**：这一格只有委派那一把工具写（`Tools/AgentToolLazy.ts` 把子代理用量记上去），
 *   `call_mcp_tool` 一格都不读。这里造一条不落库的 tool 消息挂着 —— 交出去的是一份真上下文，
 *   而不是一个转型。
 * - **`signal`**：这一次请求的那一个在 `Agent` 的 `inflight` 上、不对外（这一档的上下文里没有它），
 *   所以交出去的是一个没人按的 `AbortSignal`。代价说在这里：`abort()` 打断不了这一次已经发出去的
 *   MCP 请求，它回来之后那一句照样落在这条 tool 消息上（内核那一层此刻也已经不在等它了）。
 */
function nestedContextOf(ctx: UnknownToolContext, tool: Tool): ToolCallContext {
  return new ToolCallContext({
    agent: ctx.agent,
    cwd: ctx.agent.cwd,
    sessionId: ctx.agent.sessionId,
    tool_call: ctx.toolCall,
    tool,
    resultMessage: Message.Tool(ctx.toolCall),
    signal: new AbortController().signal,
  });
}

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
