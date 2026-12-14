/**
 * 宿主的入口：这一台跑哪个数据根、听哪个端口、装哪些过程 —— 产品决定全在这几行。
 *
 * 同包有两个文件，各自回答一个问题：
 *
 * - `cli.ts` —— 「命令行这一句怎么解释、起来之后怎么跑完」：用法串、参数解析、子命令分派、起服务与
 *   启动那五行、信号、退出码映射。它从 `argv` 走到一个退出码，不知道这一台装的是什么。
 * - 这一份 —— 「这一台是哪一台」：哪一份库、哪一份字节、哪一份配置、哪一份出厂清单（SDK 的默认实现，
 *   也是别的发行版能换的那一格）、没有配置时用哪个模型、装哪些插件。它只交给 `cli.ts` 一样东西：
 *   `assemble` 那一格（`cli.ts` 的 `HostCliDeps.assemble`）。
 *
 * 分开的判据是改动方向：换一套装法（桌面端、另一个发行版）改这一份，一行 `cli.ts` 也不用动；改子命令
 * 或退出码改 `cli.ts`，一行产品决定也不用动。合成一个文件的话，两者会在同一个 `serve()` 里接上，
 * 「哪一行是产品、哪一行是用法」就只能靠读。
 *
 * 这里会出什么错：把子命令或收尾也搬回来，就又有两处各自解释「Ctrl-C 该做什么」。
 */
import { readFile } from "node:fs/promises";

import {
  App,
  ChatCompletionsModel,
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
  writeJsonFile,
  coreIds,
  globalFetch,
  stderrLog,
  systemClock,
  wsServe,
  type ConfigFile,
} from "@ai-zen/agents-sdk";
import { runHostCli } from "./cli.js";

/**
 * 配置文件那一份读写口：读文件、写文件，文件不在就给一份空文档。
 * 归一化、出厂恢复与托管同步不在这里 —— 那是 SDK `config/bootstrap.ts` 的事，`App.start()` 在第一次
 * 读之前已经跑过那一趟，所以这里读到的是已经播种与同步过的那一份。
 *
 * 它在宿主的入口这一份而不是 `cli.ts`：交的是「这一台的配置在哪个文件」（`paths.configFile`），属于
 * 装配这一步；命令行只用结果（把 `ConfigFile` 交给 `App`），从不问文件在哪。
 *
 * 落盘用 SDK 的 `writeJsonFile`（同一份「临时文件 + rename」）：配置面现在有写口了
 * （`config.endpoints.create` 那一组 → `Config.patch()` → 这一处），半份 `config.json` 落盘就是
 * 一份读不出来的配置，下一次启动会被当成坏文件改名留档。写它这一步不该由宿主另写一份。
 *
 * 这里会出什么错：写回去的是调用方给的整份文档，谁少给一格，磁盘上那一格就没了 —— 所以 `Config.patch`
 * 先现读磁盘、只盖补丁给出来的那几格（`config/Config.ts` 的 `patch`）。
 */
function configFileAt(path: string): ConfigFile {
  return {
    async read(): Promise<unknown> {
      try {
        return JSON.parse(await readFile(path, "utf8")) as unknown;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
        throw cause;
      }
    },
    async write(document: unknown): Promise<void> {
      await writeJsonFile(path, document);
    },
  };
}

/**
 * 这一台用的模型：地址与钥匙从环境变量读，两样都在才有模型。
 * 只在数据根里那份配置一个键都没有时兜底：那种宿主没有 `models` 可解析，环境变量是唯一还知道
 * 该连哪儿的东西。有配置时走配置里的三级解析，这一台不参与。
 * 这里会出什么错：只给了一半就当模型可用，请求会打到空地址上，失败句子说的是「连接被拒」，
 * 与真正的原因（端点没配）隔了一层。
 */
function modelFromEnv(): ChatCompletionsModel | undefined {
  const baseUrl = process.env.FAKE_LLM_URL;
  const apiKey = process.env.FAKE_LLM_KEY;
  if (baseUrl === undefined || baseUrl === "" || apiKey === undefined) return undefined;
  return new ChatCompletionsModel({
    // 这一台没有配置里的那条模型：`id` 与出网名是同一个字符串（凭证归属只在这一台自己身上用得着）。
    // 有配置的宿主走 `resolveModel`，那里两格分开交（`id` 是配置 id、`wireName` 是 `modelName`）
    id: "fake-model",
    wireName: "fake-model",
    declaration: { input: ["text"], tools: false },
    baseUrl,
    apiKey,
  });
}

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
   * `seed` 是这一台的出厂清单（`TRD.md §12` 的默认实现）：SDK 导出的那一份，首启播种、托管同步与
   * 「恢复出厂」三条路读的都是它。装配方不交这一格，根根本造不出来（`AppDeps.seed` 必给）。
   */
  assemble: ({ paths, versions }) => {
    const store = new SqliteStore(paths.databaseFile);
    const app = new App({
      store,
      blobs: new FileBlobs(paths.blobDir),
      config: configFileAt(paths.configFile),
      paths,
      seed: factoryDocuments(),
      versions,
      clock: systemClock,
      ids: coreIds,
      log: stderrLog,
      fetch: globalFetch,
      serve: wsServe(),
      model: modelFromEnv(),
    });
    // 装插件是这一台的装配步骤（`App` 一个插件都不装）：顺序就是上面那份清单的顺序
    for (const plugin of PRODUCT_PLUGINS) app.install(plugin);
    return { app, closeStore: () => store.close() };
  },
});
