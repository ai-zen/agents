/**
 * 宿主的入口：这一台跑哪个数据根、听哪个端口、装哪些过程 —— 产品决定全在这几行。
 *
 * 同包有两个文件，各自回答一个问题：
 *
 * - `cli.ts` —— 「命令行这一句怎么解释、起来之后怎么跑完」：用法串、旗标解析、子命令分派、信号、
 *   退出码映射。它从 `argv` 走到一个退出码，不知道这一台装的是什么。
 * - 这一份 —— 「这一台是哪一台」：哪一份库、哪一份字节、哪一份出厂清单（SDK 的默认实现，
 *   也是别的发行版能换的那一格）、那五格后端各交哪一份、装哪些插件（含这一趟要装的那颗出口）。
 *   它只交给 `cli.ts` 一样东西：`assemble` 那一格（`cli.ts` 的 `HostCliDeps.assemble`）。
 *
 * 分开的判据是改动方向：换一套装法（桌面端、另一个发行版）改这一份，一行 `cli.ts` 也不用动；改子命令
 * 或退出码改 `cli.ts`，一行产品决定也不用动。合成一个文件的话，两者会在同一个 `serve()` 里接上，
 * 「哪一行是产品、哪一行是用法」就只能靠读。
 *
 * 这里会出什么错：把子命令或收尾也搬回来，就又有两处各自解释「Ctrl-C 该做什么」。
 */
import {
  App,
  FileBlobs,
  SqliteStore,
  asyncTasks,
  autoRefresh,
  builtinTools,
  crash,
  factoryDocuments,
  handoff,
  guard,
  mcp,
  peerSessions,
  skills,
  subAgents,
  unknownToolHint,
  userTools,
  coreIds,
  globalFetch,
  stderrLog,
  systemClock,
  trpcServe,
  upgrades,
  wsServe,
  type Plugin,
} from "@ai-zen/agents-sdk";
import { acpExit } from "@ai-zen/agents-sdk/acp";
import { hostVersion } from "@ai-zen/agents-sdk/host";
import { startRelayLink } from "./relay/RelayLink.js";
import { runHostCli, type ExitSelection } from "./cli.js";

/**
 * 这一台装哪些插件，按优先级从弱到强排（`TRD.md` §12：插件清单是产品决定）。
 *
 * 次序是**产品次序**，不是审美：`Sources` 去重是后注册者胜，所以同名时后装的那一颗说话 ——
 * 「内置最弱，用户自己写一把 `rm` 就是真会被用到的那个」（`ACCEPTANCE.md` 5.15）就靠这一行。
 * 挪动这里任何两项，先想清楚同名时该谁赢。
 *
 * - `builtinTools` 出厂那批工具；`userTools` 项目里 `tools/` 下的；`skills` 四层 `SKILL.md`；
 * - `mcp` MCP 模块：`provide` 出 `app.mcp`（五层清单与连接表）并把 `config.mcp.*` 三条登记进模块表；
 *   它**不登记来源**，所以排在哪儿不影响「同名时谁说话」；
 * - `mcp` 五层 `mcp.json` 那一条来源与服务（模块与来源同一颗：`§9` 的表格把它记成「自带」）；
 *   `subAgents` 可委派的那几条；`peerSessions` agent 之间通信那四把；
 * - `handoff` 交接模块：认领会话行上那三格（`app.rows.claim`）；
 * - `guard` 防护模块：排在 `handoff` **之后**（它 `requires: ["handoff"]`，装配期核）：两条阈值线怎么从
 *   行上 > 定义 > 出厂三层折出来只有一处（`handoff/thresholds.ts` 的 `thresholdsOf`），它写的那两格也落在
 *   交接认领的同一袋 `ext.handoff` 里 —— 交接没装，这一条线没有可依的数、写进去的那两格也抬不到线上；
 * - `unknownToolHint` 模型调了不存在的工具时按环境给一句引导；
 * - `crash` 崩溃现场：只订一个事件（`agent.failed`）、不 `provide`、不注册路由、没有 `requires` ——
 *   它既不参与「同名时谁说话」那条次序（不登记来源），也不影响任何一颗拿到的根，所以放在哪里都不改
 *   别人的行为；
 * - `autoRefresh` 刷新的时机（`ACCEPTANCE.md` 5.19 的三档）：排在最后。它只往 `app.pipelines` 上挂
 *   中间件，不登记来源、不 `provide`、不注册路由，同样不参与「同名时谁说话」；摆在末尾是因为它刷的
 *   是**前面那几颗发现出来的东西**（工具、技能、MCP）—— 「其余都装完了，最后定什么时候刷新」这个读法
 *   与它做的事是同一件。它与 `crash` 谁先谁后都不改行为（两颗都不登记来源、不提供判决）。
 */
const PRODUCT_PLUGINS = [
  builtinTools,
  // 后台任务那两把排在出厂之后、用户工具之前：同名时用户自己写的 `async_exec` 说话（账 5.15）
  asyncTasks,
  userTools,
  skills,
  // MCP 这一颗同时挂服务与它那一条来源（`§9`：模块自带「能力来源」）。它的位置就是来源的位置 ——
  // `Sources` 去重是后注册者胜，所以它排在技能之后、子代理之前（账 5.15 的产品次序）
  mcp,
  subAgents,
  peerSessions,
  handoff,
  guard,
  unknownToolHint,
  crash,
  // 刷新的时机排在最后：它刷的是上面那几颗发现出来的东西，自己既不登记来源也不挂服务，
  // 所以这一行不改任何一颗的行为 —— 放在末尾读起来就是「其余都装完了，最后定什么时候刷新」
  autoRefresh,
] as const;

process.exitCode = await runHostCli(process.argv.slice(2), {
  /**
   * 装配根。行落在数据根下那份库上：宿主重启之后会话与项目还在原处；字节落在数据根下的 `assets/`：
   * 一份字节一份文件，文件名就是它的内容摘要 —— 重启之后素材本身也还在。
   * `closeStore` 与库一起交回去：收尾第 ⑤ 步关的必须是这里开的那个库。
   *
   * `seed` 是这一台的出厂清单（`TRD.md §12` 的默认实现）：SDK 导出的那一份，首启播种与「恢复出厂」
   * 两条路读的都是它。装配方不交这一格，根根本造不出来（`AppDeps.seed` 必给）。
   */
  assemble: ({ paths, versions, launcher, exit, requestExit, requestShutdown }) => {
    const store = new SqliteStore(paths.databaseFile);
    const app = new App({
      store,
      blobs: new FileBlobs(paths.blobDir),
      paths,
      seed: factoryDocuments(),
      versions,
      launcher,
      clock: systemClock,
      ids: coreIds,
      log: stderrLog,
      fetch: globalFetch,
      serve: wsServe(),
    });
    // 装插件是这一台的装配步骤（`App` 一个插件都不装）：先装清单里那几颗，再装这一趟要的出口
    for (const plugin of productPlugins(exit, requestShutdown)) app.install(plugin);
    // 升级那一颗只在 `serve` 那一趟装：它要的 `host.upgrade` 只在 ws 那一条线上有人叫，而 `acp` 那一趟
    // 的编辑器发不出这一条（`TRD.md` §17.2 那一列）。它也是插件而不是清单里的一格，因为它吃的是这一个
    // 进程的退出能力（`requestExit`）
    if (exit.kind === "serve") app.install(upgrades({ requestExit }));
    if (exit.kind === "acp") app.install(acpExit());
    return { app, closeStore: () => store.close() };
  },
});

/**
 * 这一趟要装的那一份插件清单：产品清单 + 出口那一颗。
 *
 * 为什么出口要按 `exit` 选而不能无条件放在清单里：`Modules.start()` 会把每一个挂上的服务的 `start()` 都
 * 叫一遍（`app/Modules.ts`），两颗出口都装上就会同时起两条：`serve` 那一趟会顺带在 stdio 上说 ACP，
 * `acp` 那一趟会顺带绑一个端口。
 */
function productPlugins(exit: ExitSelection, requestShutdown: () => void): Plugin[] {
  const plugins: Plugin[] = [...PRODUCT_PLUGINS];
  if (exit.kind === "serve") {
    const relay = exit.relay;
    plugins.push(
      trpcServe({
        host: exit.host,
        port: exit.port,
        requestShutdown,
        ...(relay === undefined
          ? {}
          : {
              relay: (accept, log) =>
                startRelayLink({
                  url: relay.url,
                  hostId: relay.hostId,
                  hostKey: relay.hostKey,
                  hostVersion: hostVersion(),
                  accept,
                  log,
                }),
            }),
      }),
    );
  }
  return plugins;
}
