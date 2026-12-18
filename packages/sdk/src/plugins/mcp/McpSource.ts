/**
 * `mcp` 来源：盘上那五层 `mcp.json` 里有几台可用服务器就报几条，另报五把工具。
 *
 * 三段各做一件事：
 *
 * - `discover` 读盘（`McpConfig.servers`，五层合并、近层赢、停用的不在），**一台都不连**。
 *   与旧版 `McpScopePlugin.discover`（`reference/agents/packages/sdk/src/scope/plugins/mcp/
 *   McpScopePlugin.ts:57-77`）同一口径：这一拍只重读清单，然后对账 —— 把配置里已经没有的、
 *   或者定义变了的那几台**断掉**（`staleMcpConnections`），新增的不连、一个字节都不动的不动；
 * - `candidates` **只报名字**：每台可用服务器在 `mcps` 维一条（名字即服务器名），五把工具在
 *   `tools` 维各一条。这里一个网络动作、一把工具都不许有 —— 装配会把没放行的候选也走一遍，
 *   在这里连就等于连上了没被允许的服务器；
 * - `instantiate` 只造放行过的那几个名字：`load_mcp` 的枚举里只列 `mcps` 维放行过的那几台。
 *
 * **连接在 `load_mcp` 里懒建**（旧版 `mcpTools.ts:88-101`）：发现那一拍不连，`call_mcp_tool` /
 * `read_mcp_resource` 也不连 —— 没连着就回一句「先 `load_mcp` 连」。上一片把 `connectAll` 放在了
 * 发现这一拍，三条后果都是真的：被 `mcps` 维拒掉的服务器照样被连上（`workspace/Sources.ts`
 * 文件头写的是「先筛后造，没放行的来源不去连」）；`deny: {tools: ["load_mcp"]}` 不再是「切断披露
 * 通道」（模型仍能拿 `call_mcp_tool` 去打一台已经连上的服务器）；一次装配会连上一堆没人要的服务器。
 *
 * 这五把工具为什么各占 `tools` 维一个名字：**「拒绝即切断披露通道」**（技能那片定的口径，
 * `skills/SkillSource.ts:11-17`）。`load_mcp` 是清单唯一一条入口 —— 被禁的服务器不进它的枚举
 * 就够了，而「连这把工具也不给」是另一件事：客户端写 `deny: {tools: ["load_mcp"]}` 要的是后者。
 * 任务那两把（`get_mcp_task_result` / `cancel_mcp_task`）同一条：它们只能用在已经拿到的句柄上，
 * 而句柄只从 `call_mcp_tool` 那里回来 —— 禁了取结果那一条，`call_mcp_tool` 交回的句柄就是一句废话，
 * 那正是客户端想要的效果。
 *
 * 连接与清单一样都不进这个来源的构造参数：`discover` 只把**定义**（配置）留在按目录的那张表里，
 * 连接与清单每次都从模块那一份服务现取（`app.mcp` 的 `connections`，两者是会变的事实）。
 *
 * 这里会出什么错：把 `connect` 或者「造工具」挪进 `candidates`。前者会连上没被允许的服务器，
 * 后者让枚举里带着几个被禁的名字，而界面上看不出是谁装进去的。
 */
import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Permissions } from "../../modules/definition/Permissions.js";
import { Mcp } from "./Mcp.js";
import type { Candidates, Source } from "../../modules/workspace/Sources.js";
import type { McpConnectable } from "./records.js";
import {
  CALL_MCP_TOOL,
  CallMcpTool,
  CancelMcpTaskTool,
  GetMcpTaskResultTool,
  LOAD_MCP_TOOL,
  LoadMcpTool,
  READ_MCP_RESOURCE_TOOL,
  ReadMcpResourceTool,
} from "./mcpTools.js";
import { CANCEL_MCP_TASK_TOOL, GET_MCP_TASK_RESULT_TOOL } from "./McpTaskNotice.js";

/**
 * 这个来源从根上拿的那几格：上限与素材域（那五把工具要用）、模块容器（清单与连接表从它那儿取）、
 * 日志（对账断掉的那几条在这里记一句）。
 * 它不声明 `requires`：这几格都是根的构造参数造出来的，一台宿主不可能「没有某一格」。
 *
 * 清单与连接表没有单独的格子：它们是本模块那一份服务上的两件（`app.mcp` 的 `config` 与
 * `connections`），按名字取（`Mcp.of`）—— `App` 不为哪个模块开字段（§9 末句）。
 */
export type McpSourceDeps = Pick<App, "config" | "settings" | "assets" | "module" | "clock" | "log">;

/** 一台宿主一份：它由来源那一颗插件（`plugins/mcp/McpServers.ts`）在安装时登记一次 */
export function mcpSource(app: McpSourceDeps): Source {
  return new McpSource(app);
}

class McpSource implements Source {
  readonly id = "mcp";
  /**
   * 每个目录上一次发现出来的那几台（**定义**，不是连接）：对账要与「上一次」比对，所以留一份。
   * 这里没有连接，也就没有「第二次会重连」这回事。
   */
  private readonly servers = new Map<string, readonly McpConnectable[]>();

  constructor(private readonly app: McpSourceDeps) {}

  /**
   * 读盘 + 对账，**一台都不连**。
   *
   * 这里会出什么错：把「连」放在这一拍（上一片就是这样），发现那一刻就替所有可用服务器起了子进程 ——
   * 而发现发生在筛选之前，于是被拒的也被连上、`deny: {tools: ["load_mcp"]}` 也不再切断通道。
   *
   * 重读而不是「发现过就跳过」：对账要拿新清单与上一次比，跳过的那一次就没有可比的东西。
   * `Workspace.discover` 一个目录只跑一次，所以这只是给「有人直接调它」留的路；重读几 KB 的
   * 五份文件，且这一拍根本不建连接，重复调用不会多出任何一条连接（连接表按 (目录, 名字) 去重，
   * 何况这里一个 `connect` 都没有）。
   */
  async discover(cwd: string): Promise<void> {
    // 五层的合并与停用语义全在 `McpConfig` 里（这一片一个字都不改）：这里只拿「现在能用哪些」
    const { config, connections } = Mcp.of(this.app);
    const available = await config.servers(cwd);
    // 对账（只断不连）：配置里删掉的、新近被停用的（两者都不在 `available` 里）、以及定义变了的，
    // 那几条连接不能再按旧的口径用；新增的一台都不连，保持懒连接
    const stale = staleMcpConnections(this.servers.get(cwd) ?? [], available);
    this.servers.set(cwd, available);
    if (stale.length === 0) return;
    await Promise.all(stale.map((name) => connections.disconnect(cwd, name)));
    // 断掉的那几条得有人说出来：刷新那张回执里没有这一格（它是核心的账，不记模块的事），
    // 不说的话就成了「几条连接悄无声息地没了」
    this.app.log.warn(
      `[mcp] Dropped ${stale.length} connection(s) in "${cwd}": ${stale.join(", ")}`,
    );
  }

  /**
   * 只报候选，两类，都不造工具：
   *
   * - 每台可用服务器一条，维度 `mcps`，名字是服务器名；
   * - 工具五条，维度 `tools`，名字是 `load_mcp` / `call_mcp_tool` / `read_mcp_resource` /
   *   `get_mcp_task_result` / `cancel_mcp_task`。
   *
   * 候选上那一格 `tool` 只能是工厂（装配从不调它们 —— 真工具要放行名单，只能在 `instantiate` 里造）。
   * 万一有人真调了：每台服务器那条给一把只放行它自己的、另五把给一把白名单为空的 ——
   * 它们不会把没放行的东西列出去，也不会因为被造了一下就连上谁。
   */
  candidates(ctx: { cwd: string; model: ModelDeclaration }): Candidates {
    const available = this.listIn(ctx.cwd);
    return [
      ...available.map((server) => ({
        name: server.id,
        dimension: "mcps" as const,
        tool: () => new LoadMcpTool(this.app, [server]),
      })),
      {
        name: LOAD_MCP_TOOL,
        dimension: "tools" as const,
        tool: () => new LoadMcpTool(this.app, []),
      },
      {
        name: CALL_MCP_TOOL,
        dimension: "tools" as const,
        tool: () => new CallMcpTool(this.app, []),
        // 它把媒体字节落进素材域：那一格不在的宿主上，这把工具装了也跑不动
        requires: "assets",
      },
      {
        name: READ_MCP_RESOURCE_TOOL,
        dimension: "tools" as const,
        tool: () => new ReadMcpResourceTool(this.app, []),
        // 与 `call_mcp_tool` 同一档：资源里的 blob 也走素材域（图片）
        requires: "assets",
      },
      {
        name: GET_MCP_TASK_RESULT_TOOL,
        dimension: "tools" as const,
        tool: () => new GetMcpTaskResultTool(this.app, []),
        // 任务结果就是一次工具调用的结果：媒体那一支与 `call_mcp_tool` 同一条路
        requires: "assets",
      },
      {
        name: CANCEL_MCP_TASK_TOOL,
        dimension: "tools" as const,
        tool: () => new CancelMcpTaskTool(this.app, []),
      },
    ];
  }

  /**
   * 造放行过的那五把。两个名单各管一件事：
   *
   * - **服务器**（`mcps` 维的名字）：`ctx.names` 里那几台就是 `load_mcp` 的枚举与 `call_mcp_tool` /
   *   `read_mcp_resource` / 任务那两把的白名单；
   * - **工具本身**（`tools` 维的名字）：名字在 `ctx.names` 里才造 —— 没有它，客户端把整条披露通道
   *   关掉了。一台服务器都没放行而工具放行时，照造一把枚举为空的：模型看得见这把工具、点不出任何
   *   服务器，那句话是「还没有可连的服务器」而不是「你没有这个能力」。
   *
   * 这里不建任何连接：造出来的工具都是懒的，谁被真调用谁才去连。
   */
  instantiate(ctx: {
    cwd: string;
    model: ModelDeclaration;
    allowed: Permissions;
    names: readonly string[];
  }): readonly Tool[] {
    const available = this.listIn(ctx.cwd);
    const allowedMcps = available.filter((server) => ctx.names.includes(server.id));

    const tools: Tool[] = [];
    const allowedIds = allowedMcps.map((server) => server.id);
    if (ctx.names.includes(LOAD_MCP_TOOL)) tools.push(new LoadMcpTool(this.app, allowedMcps));
    if (ctx.names.includes(CALL_MCP_TOOL)) tools.push(new CallMcpTool(this.app, allowedIds));
    if (ctx.names.includes(READ_MCP_RESOURCE_TOOL)) {
      tools.push(new ReadMcpResourceTool(this.app, allowedIds));
    }
    if (ctx.names.includes(GET_MCP_TASK_RESULT_TOOL)) {
      tools.push(new GetMcpTaskResultTool(this.app, allowedIds));
    }
    if (ctx.names.includes(CANCEL_MCP_TASK_TOOL)) {
      tools.push(new CancelMcpTaskTool(this.app, allowedIds));
    }
    return tools;
  }

  private listIn(cwd: string): readonly McpConnectable[] {
    return this.servers.get(cwd) ?? [];
  }
}

/**
 * 对账结论：这些服务器的连接必须断掉（旧版 `McpScopePlugin.ts:132-154` 的同一份）。
 *
 * 两类：已经不在这次发现里的（配置里删了 / 被停用了），以及定义变了的（连接不能再按旧定义用）。
 * 新增的不在结论里 —— 新增不主动连，保持懒连接。
 */
function staleMcpConnections(
  previous: readonly McpConnectable[],
  discovered: readonly McpConnectable[],
): string[] {
  const nextById = new Map(discovered.map((config) => [config.id, config]));
  const stale: string[] = [];
  for (const before of previous) {
    const after = nextById.get(before.id);
    if (after === undefined || definitionFingerprint(before) !== definitionFingerprint(after)) {
      stale.push(before.id);
    }
  }
  return stale;
}

/**
 * 「定义」的指纹（旧版 `McpScopePlugin.ts:156-172`）：哪些字段变了，就算连接不能再用。
 *
 * 算进来的是连接事实：transport 以及各 transport 的入参（command / args / env / url / headers /
 * oauth）。不算 `description` —— 它只影响 `load_mcp` 给人看的那段文字，与怎么连无关，改它不该
 * 把一条好连接断掉。`id` 也不进指纹：按 id 配对的，同一 id 才比。
 */
function definitionFingerprint(config: McpConnectable): string {
  const { id: _id, description: _description, ...definition } = config;
  return canonicalJson(definition);
}

/** 递归按键名排序的 JSON：对象字段顺序不算差异（同一份配置不同写法不该被当成「变了」） */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
