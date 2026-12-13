/**
 * 宿主的入口：这一台跑哪个数据根、听哪个端口、装哪些过程 —— 产品决定全在这几行。
 *
 * 子命令、数据根与端口的解析、信号、收尾、升级、出网、ACP 都在 SDK 里（`@ai-zen/agents-sdk/host` 的
 * `runHostCli`）。这一份只回答一件 SDK 说不出来的事：这一台的根怎么装配 —— 哪一份库、哪一份字节、
 * 哪一份配置、没有配置时用哪个模型。
 *
 * 这里会出什么错：把子命令或收尾也搬回来，就又有两处各自解释「Ctrl-C 该做什么」；搬空之后这个包只剩
 * `package.json` 与 `rolldown.config.mjs`（打成一个文件、`tsc` 只出声明）。
 */
import {
  App,
  ChatCompletionsModel,
  FileBlobs,
  SqliteStore,
  asyncTasks,
  autoRefresh,
  builtinTools,
  crash,
  handoff,
  guard,
  mcp,
  mcpServers,
  peerSessions,
  skills,
  subAgents,
  unknownToolHint,
  userTools,
} from "@ai-zen/agents-sdk";
import { configFileAt, runHostCli } from "@ai-zen/agents-sdk/host";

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
 * - `mcpServers` 五层 `mcp.json` 那一条来源（`requires: ["mcp"]`，所以必须排在模块之后）；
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
  // MCP 模块挨着它那一条来源：模块只 `provide` 服务、不登记来源，所以这一行不影响同名的胜负；
  // 放在来源之前是因为那一颗 `requires: ["mcp"]`（清单与连接表都在模块手上，装配期就核）
  mcp,
  mcpServers,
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
   */
  assemble: ({ paths, versions }) => {
    const store = new SqliteStore(paths.databaseFile);
    const app = new App({
      store,
      blobs: new FileBlobs(paths.blobDir),
      config: configFileAt(paths.configFile),
      paths,
      versions,
      model: modelFromEnv(),
    });
    // 装插件是这一台的装配步骤（`App` 一个插件都不装）：顺序就是上面那份清单的顺序
    for (const plugin of PRODUCT_PLUGINS) app.install(plugin);
    return { app, closeStore: () => store.close() };
  },
});
