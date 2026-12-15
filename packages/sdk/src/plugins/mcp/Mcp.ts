/**
 * MCP 模块挂在根上的那一份服务（读作 `app.mcp`，`TRD.md` §6.1 的「贡献」那一口 `app.provide`）。
 *
 * 模块表上这一格写着「提供 `app.mcp`、路由组 `mcp.*`、自带连接表、任务表、能力来源」。这一份服务
 * 收拢的是**要被两个以上的人看见的那两件**：
 *
 * - {@link Mcp.config}（`McpConfig`）：五层 `mcp.json` 合成一份清单、每条写在哪一层、写回哪一层。
 *   它没有快照（每次问都是现读），所以它是「按目录问的服务」而不是「一份配置」；
 * - {@link Mcp.connections}（`McpConnections`）：一台服务器在一个目录里一条连接，整个宿主共用这一份
 *   （键是「目录 + 服务器名」）。装配两次要拿到的是同一条连接，靠的就是这**一个**对象。
 *
 * 两件为什么收在同一格而不是留在根的两格上：根不为哪个模块开字段（§9 末句），而这两件是同一条命 ——
 * 清单一改，连接的账就跟着对（`McpSource.discover` 只断不连），连接一断，清单就失效。合成一格之后，
 * 「`app.mcp` 在不在」与「这台宿主有没有 MCP」是同一件事：没装这一颗，两件都不存在，那五把工具与
 * 那一条来源也不在（来源那一颗 `requires: [\"mcp\"]`）。
 *
 * 还有四件挂在它身上，因为它们都是「这一模块自己的事」，别处插不上手：
 *
 * - {@link Mcp.start}：根起来之后先读一遍不依赖项目的那两层 `mcp.json`（写坏的那份在启动那一刻就说
 *   出来）。由 `App.start()` 的最后一步（`Modules.start()`）叫，核心不认识 `mcp` 这个名字；
 * - {@link Mcp.refresh}：收到 `workspace.refreshed` 之后，把项目那三层 `mcp.json` 重读一遍 ——
 *   盘上那一份本来就是本模块的，重读也就归本模块自己（核心不出现任何一个模块名，§9 末句）；
 * - {@link Mcp.close}：收尾时把所有连接断掉。**由模块自己做**，因为「有哪些连接、怎么断」只有它知道；
 *   `App.stop()` 的最后一步（`Modules.close()`）把那几个写着 `close()` 的服务等一遍；
 * - {@link Mcp.of}：模块内部（`plugins/mcp/` 那几份、`plugins/unknown-tool-hint`、`workspace/reload.ts`）
 *   从根上取这一份服务的唯一写法。取的人是「按名字取」而不是「读根上一格」，所以 `App` 上不必有
 *   `readonly mcp` 那样一格。
 *
 * 这里会出什么错：在别处再造一份 `new McpConfig(...)` / `new McpConnections(...)`（例如「工具拿一份
 * 自己用的更方便」）。连接表是「一台服务器一个目录一条」，两份就是两张在途表 —— 断开与空闲超时各看
 * 各的那一半，子进程于是没人收。
 */
import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { McpConfig } from "./McpConfig.js";
import { McpConnections } from "./McpConnections.js";

/**
 * 这一模块挂在根上的名字（`app.mcp`、握手那格的 `modules`、`app.module<Mcp>(…)` 里那个字符串）。
 *
 * 一处定义：`provide` 用它，取用它的人也用它。抄成两个字面量的话，改名那天只会改一处 —— 而另一处
 * 一声不响地取不到东西（`undefined` 在两侧都是「没装」这个合法的答案）。
 */
export const MCP_MODULE = "mcp";

/**
 * 这一份服务要的那几格：五层文件拼路径的根（`paths`）、握手自报的版本（`versions`）、会话域
 * （任务终态要投进发起那次调用的那一段）、表单域（服务器反过来问人的那张表挂在它上面）与日志。
 *
 * 挑这几格而不是整个根：`Pick<App, …>` 同时是「根上有没有这一格」的判据。会话域与表单域只在
 * `McpConnections` 里现读 —— 服务挂在安装那一刻，而这两域在根造好之后才在，两件事不冲突
 * （取的是对象本身，不是它的快照）。
 */
export type McpDeps = Pick<App, "paths" | "versions" | "sessions" | "forms" | "log">;

export class Mcp {
  /** 五层 `mcp.json` 那一面：清单、层归属、写回。每次问都是现读 */
  readonly config: McpConfig;
  /** 连接表：一台服务器在一个目录里一条，整个宿主共用这一份 */
  readonly connections: McpConnections;

  constructor(private readonly app: McpDeps) {
    this.config = new McpConfig(app);
    this.connections = new McpConnections(app);
  }

  /**
   * 起来：把不依赖项目的那两层 `mcp.json`（数据根与用户主目录）先读一遍。
   *
   * 读到的内容不留下（`McpConfig` 不留缓存，见它文件头第 1 条），所以这一趟唯一的产物是「哪一份读不
   * 出来」那一行 stderr —— 它在启动那一刻就说出来，不必等第一个项目问起清单才发现。项目那三层要一个
   * 目录，不在这一趟里：那两处是 `workspace.open` 的发现与 `workspace.refreshed`（本模块那一处订阅调的
   * {@link Mcp.refresh}）。
   *
   * 名一格，由 `App.start()` 的最后一步（`Modules.start()`）叫：模块自己的准备归模块自己，核心不认识
   * `mcp` 这个名字（§9 末句）。
   */
  async start(): Promise<void> {
    await this.config.reload();
  }

  /**
   * 重读：把一个项目那三层 `mcp.json` 再读一遍（写坏的那一份此刻就说出来）。
   *
   * 叫它的是本模块自己那一处订阅（`plugins/mcp/index.ts` 的 `app.on("workspace.refreshed", …)`）：
   * 盘上那一份归本模块，所以「刷新之后重读」不靠核心按名字找到这里来（`TRD.md` §9 末句）。
   *
   * **它不抛**：订阅那一头是同步派发的，没人 await 这一句 —— 抛出去就是一条未处理的 rejection，
   * 宿主进程会为了一个写坏的文件升天。读不出来的那一份自己记一句，其余照旧（`McpConfig.reload` 的
   * 那一趟里本来就是「坏文件各记一句」）。
   */
  async refresh(cwd: string): Promise<void> {
    try {
      await this.config.reload(cwd);
    } catch (cause) {
      this.app.log.warn(
        `[mcp] Reloading the MCP list for "${cwd}" failed: ${describe(cause)}; this project keeps running on the previous one`,
      );
    }
  }

  /**
   * 收尾：把这台宿主上连着的每一台都断掉（stdio 起的那几个子进程、HTTP 的长连接都从这里收）。
   *
   * 名一格、所做的一件事只有这一件：`App.stop()` 的最后一步（`Modules.close`）等它跑完。会话那一趟
   * 已经先收过了（`Sessions.closeAll`），所以走到这里时，挂在这些连接上的工具调用都已经结束 ——
   * 先断连接的话，那些工具收到的是「连接没了」而不是「这一轮被中止了」（`App.stop` 的第 2 条）。
   *
   * 不重试、不吞错：断不掉的那一条由 `McpConnections` 自己记一句（`closeQuietly`），这一层照旧把
   * 整趟做完 —— 一台坏端点不该让其余的连接留在进程里。
   */
  async close(): Promise<void> {
    await this.connections.disconnectAll();
  }

  /**
   * 根上那一格（`app.mcp`）。装不上这一颗就没有它 —— 那五把工具、那一条来源、那三条过程都是这一颗
   * 登记的，所以走得到这里而取不到只可能是装配错了：报出来，不让行。
   *
   * 与 `Handoff.of` 同一个形状（`plugins/handoff/Handoff.ts`）：模块内部取自己那一份服务只走这一处，
   * 于是「`provide` 的名字」与「取的写法」不会漂成两个格子。
   */
  static of(app: Pick<App, "module">): Mcp {
    const service = app.module<Mcp>(MCP_MODULE);
    if (service === undefined) {
      throw new Error("根上没有 app.mcp：mcp 这一模块没挂上，拿不到它那一份服务");
    }
    return service;
  }
}
