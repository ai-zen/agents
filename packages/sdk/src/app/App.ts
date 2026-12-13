/** 全仓唯一的上下文：域入口、四张登记表与生命周期。 */
import type { Model } from "@ai-zen/agents-core";

import { Assets } from "../asset/Assets.js";
import { Images } from "../asset/Images.js";
import { Config, type ConfigFile } from "../config/Config.js";
import { bootstrapDataRoot, configRecoveredNotice } from "../config/bootstrap.js";
import { Definitions } from "../definition/Definitions.js";
import { Events, type AppEventName, type EventHandler } from "../events.js";
import { Forms } from "../form/registry.js";
import { McpConfig } from "../mcp/McpConfig.js";
import { McpConnections } from "../mcp/McpConnections.js";
import { mcpSource } from "../mcp/McpSource.js";
import { subAgentSource } from "../subagents/SubAgentSource.js";
import { Notices } from "../notice/Notices.js";
import { builtinTools } from "../plugins/builtin-tools/index.js";
import { handoff } from "../plugins/handoff/index.js";
import { peerSessionSource } from "../session/peers/PeerSessionSource.js";
import { Sessions } from "../session/Sessions.js";
import { skillSource } from "../skills/SkillSource.js";
import { databaseArchivedNotice } from "../store/archived.js";
import type { Blobs, Store } from "../store/Store.js";
import { userToolSource } from "../usertools/UserToolSource.js";
import { Sources } from "../workspace/Sources.js";
import { Workspaces } from "../workspace/Workspaces.js";
import { Modules } from "./Modules.js";
import { Pipelines, type Middleware, type StageName } from "./Pipelines.js";
import type { Plugin } from "./Plugin.js";
import { Rows } from "./Rows.js";
import { Routes } from "./Routes.js";

/** 宿主读盘的那几个固定位置。宿主与命令行读同一份 */
export interface Paths {
  readonly dataRoot: string;
  /** 库文件：旧库不碰、不迁移 */
  readonly databaseFile: string;
  /** 字节通道的落地目录：一份字节一份文件 */
  readonly blobDir: string;
  /** 用户可编辑的那份配置 */
  readonly configFile: string;
  /** Agent 定义的目录：一份文件一条定义 */
  readonly agentsDir: string;
  /**
   * 子代理定义的目录（`sub-agents/`）：一份文件一条带 `function` 的定义 —— 它同时是一把工具。
   * 与 `agentsDir` 分开是因为两个目录的回答不一样：`agents/` 里的是「用哪条助手」，
   * `sub-agents/` 里的是「模型手上多了哪把可委派的工具」（旧版同一处分两个目录，
   * `reference/agents/packages/host/src/modules/config/constants.ts:301`）。
   */
  readonly subAgentsDir: string;
  /**
   * 用户主目录那一格（旧版 `DiscoveryDeps.homeDir` 的同一个值）：今天只有技能那四层里最远的一层
   * `<它>/.agents/skills` 用它。哪个域在它下面有层、层叫什么，由那个域自己说 —— 这一格只负责
   * 「用户主目录在哪儿」，不替哪个能力许愿。
   */
  readonly homeDir: string;
}

/**
 * 这一份构建自报的三个版本号：宿主、它捆着的 SDK、SDK 底下的 Core。
 *
 * 三个数由产品在构建期定下来，接进根这一格里——任何一层都读不出它：SDK 与 Core 被捆进宿主产物，
 * 运行期 `node_modules` 里没有它们。
 * 这里会出什么错：让某一层自己去读盘猜版本，装出来的包里那几格
 * 会报成宿主的版本。
 */
export interface Versions {
  readonly host: string;
  readonly sdk: string;
  readonly core: string;
}

/**
 * 不知道版本时的那一份：嵌进根里没给 `versions` 的宿主（用例、脚本、别人的装配）报的就是它。
 * 三格都写 `unknown` 而不是留空串：空串在该显示版本的地方看起来像「这一版没有版本号」。
 */
export const UNKNOWN_VERSIONS: Versions = { host: "unknown", sdk: "unknown", core: "unknown" };

/**
 * 根的外部依赖：只放外部世界与可替换后端，业务算法一概不进。
 */
export interface AppDeps {
  readonly store: Store;
  readonly blobs: Blobs;
  /** 配置文件的读写口；读进来的那一份由 `App.config` 持有 */
  readonly config: ConfigFile;
  readonly paths: Paths;
  /**
   * 这一份构建是哪个版本：宿主自报的那一格。不给就是三格 `unknown`。
   */
  readonly versions?: Versions;
  /**
   * 这台宿主用的模型：只在配置一个键都没有读进来时兜底（指向一份空数据根的宿主就是这样），
   * 不再是主路 —— 有配置时模型由配置里那三级解析出来。
   */
  readonly model?: Model;
}

/**
 * 全仓唯一的上下文。
 * 这里会出什么错：模块用 Pick<App, ...> 声明自己依赖哪几格，挑不到的格说明根缺一格 —— 往根上补，不许在模块内部绕。
 */
export class App {
  readonly store: Store;
  readonly blobs: Blobs;
  readonly paths: Paths;
  readonly model: Model | undefined;
  /** 这一份构建自报的三个版本号；没给就是三格 `unknown` */
  readonly versions: Versions;

  readonly config: Config;
  readonly definitions: Definitions;
  /**
   * MCP 服务器的清单：五层 `mcp.json` 合成一份，谁写在哪一层、哪一层能写。
   * 这一格没有快照（每次问都是现读），所以它是「按目录问的服务」而不是「一份配置」——
   * 五层里三层是某个项目的，根上没有目录这一格。
   */
  readonly mcp: McpConfig;
  /**
   * MCP 的连接：一台服务器在一个目录里一条，整个宿主共用这一份。
   * 它与上面那一格是两件事：那一格回答「盘上写着哪些」（每次现读），这一格回答「这会儿连着哪些」
   * （按 (目录, 服务器名) 记账，`App.stop()` 里断开）。装配两次拿到的必须是同一条连接，所以它在根上。
   */
  readonly mcpConnections: McpConnections;
  /** 素材域：一份字节一行，字节按内容摘要落在 `blobs` 上 */
  readonly assets: Assets;
  /** `app.images` 背后那一份：只读配置，配置一换它跟着换 */
  private readonly imageModels: Images;
  /**
   * 图片模型那一格（`TRD.md` §8）：**配了图片模型才在** —— 没有它就是 `undefined`，
   * `app.has("images")` 于是为假，`generate_image` 的 `requires` 那一筛把工具摘掉。
   *
   * 是 getter 不是字段：配置在 `start()` 里才读进来，而问这一格的时刻在装配那一拍（`§5.2`）。
   */
  get images(): Images | undefined {
    return this.config.imageModels.length > 0 ? this.imageModels : undefined;
  }
  /** 通知域：给用户看的短句子，与消息那条通道分开 */
  readonly notices: Notices;
  /**
   * 表单域：挂着等人填的那几张表，只活在内存里（`form/registry.ts`）。
   * 它在根上而不是某个模块里：往它里面出表的不止交接那一处（接下来的 MCP elicitation 也落在它上面），
   * 而读它的是会话那条流（`_form` 那一片）与两条过程 —— 三处都得看得见同一本账。
   */
  readonly forms: Forms;

  readonly workspaces: Workspaces;
  readonly sessions: Sessions;

  readonly events = new Events();
  readonly pipelines = new Pipelines();
  readonly modules = new Modules();
  readonly routes = new Routes();
  /** 能力的来源：按注册顺序，不排序；装配时逐个问过去 */
  readonly sources = new Sources();
  /**
   * 模块认领的行扩展格（`TRD.md` §4.2）：插件第五个口，`rows.claim(entity, cells)`。
   * 行过线时由 `session/records.ts` 按这里的认领把 `ext` 里那几格抬到顶格。
   */
  readonly rows = new Rows();
  /** 装上的插件：按装上的先后，`id` 唯一（{@link install}） */
  private readonly plugins = new Map<string, Plugin>();

  /**
   * 在途的那一次收尾：第二次 `stop()` 拿到的是**同一句 promise**，不会从头再拆一遍已经拆掉的东西。
   * 这不是防御性编程，是一个真实的窗口：`host.shutdown` 与信号各自排在事件循环上，先到的那一句
   * 做、后到的那一句等（旧版同一个做法，`reference/agents/packages/host/src/app.ts:757-765`）。
   */
  private stopping?: Promise<void>;

  constructor(deps: AppDeps) {
    this.store = deps.store;
    this.blobs = deps.blobs;
    this.paths = deps.paths;
    this.model = deps.model;
    this.versions = deps.versions ?? UNKNOWN_VERSIONS;
    this.config = new Config(deps.config);
    // `app.images` 后面那一份（配了图片模型时由 getter 交出去）：它只读配置，所以在配置之后造
    this.imageModels = new Images(this.config);
    this.definitions = new Definitions({ paths: this.paths });
    this.mcp = new McpConfig({ paths: this.paths });
    this.mcpConnections = new McpConnections(this);
    this.assets = new Assets(this);
    // 会话与项目互相要对方（装配要项目的活物，删项目要删会话）：把根递过去，各自在调用那一刻才取那一格
    this.sessions = new Sessions(this);
    this.workspaces = new Workspaces(this);
    // 通知挂在会话的订阅上：它也要到推那一片的那一刻才取到活物，所以放在会话之后
    this.notices = new Notices(this);
    // 表单也挂在会话的订阅上（`_form` 那一片），理由同上；它要的第三格是通知域那一句翻译口
    this.forms = new Forms(this);
    // 能力的来源按「弱的先登记、强的后登记」排：`Sources` 去重是**后注册者胜**，所以同名时后到的
    // 说话。这一行次序就是产品次序（旧版 `allInOne.ts:28-48` 的同一张表）：内置最弱 —— 用户自己写
    // 一把 `rm` 就是真会被用到的那个（`ACCEPTANCE.md` 5.15）。内置工具是 sdk 自己的代码、必装，
    // 它不应当是宿主接线时的一句可选动作：漏接一次，这台宿主一把出厂工具都没有
    //
    // 它今天是一颗插件（`plugins/builtin-tools`），装在最前面：装的位置就是这一次登记在次序里的
    // 位置 —— 挪到 `start()` 里去装的话，内置会排到用户工具之后，同名时变成内置盖掉用户那把，
    // 5.15 那条行为就反过来了
    this.install(builtinTools);
    // 交接模块：它认领会话行上那三格（`app.rows.claim`，插件第五个口）。装在这里是暂时的 ——
    // `TRD.md` §12 说插件清单是宿主的产品决定，整张清单搬到 `packages/host` 是下一笔
    this.install(handoff);
    // 用户工具：两层 `tools/` 目录里的 `.js` / `.mjs`，一个文件一把工具。它们是从盘上加载的**可执行
    // 内容**（`import()` 求值，旧版同一件事），而 `import()` 是异步的、装配那一步是同步的，所以发现
    // 排在这个目录第一次被要的时候（`Workspace.discover`），候选只有一个名字。坏文件只记一句、
    // 跳过它自己。排在内置之后：同名的内置工具让位给用户自己写的那个
    this.sources.register(userToolSource(this));
    // 技能：四层目录里的那些 `SKILL.md`，装配上只贡献一把 `load_skill`。它按目录读写盘，
    // 所以发现排在这个目录第一次被要的时候（`Workspace.discover`），候选只有一份
    this.sources.register(skillSource(this));
    // MCP：五层 `mcp.json` 里的服务器，装配上贡献两台入口工具（`load_mcp` / `call_mcp_tool`）与
    // `mcps` 维的候选。排在技能之后、会话域之前 —— 次序照旧版那张表（`allInOne.ts:28-48`）：
    // 内置 → 用户工具 → 技能 → MCP → subagent。它与技能同一档（都要按目录读盘、发现时才连），
    // 而会话域那四把是必装的出厂能力、与盘上有什么无关，排最后
    this.sources.register(mcpSource(this));
    // 子代理：`sub-agents/` 里带 `function` 的那几条定义，一条一把可被委派的工具。排在 MCP 之后 ——
    // 次序照旧版那张表（`allInOne.ts:28-48`）：内置 → 用户工具 → 技能 → MCP → subagent。
    // 它在数据根那一层读的是 `definitions`（已经读进来的那几份），只有项目层才自己读盘
    this.sources.register(subAgentSource(this));
    // agent 之间通信那四把（开一段对等会话 / 投一句话 / 看状态 / 唤醒）属于会话域，必装：
    // 它们在根上登记，而不是在宿主的 `builtinSource` 里 —— 后者说的才是「这台宿主装了哪些
    // 出厂工具」。四个名字只在 `session/peers` 定一次，装配那一侧的字面量也从那里来
    this.sources.register(peerSessionSource(this));
  }

  /**
   * 装一颗插件（`TRD.md` §6.1）：核完名字与依赖，再 `install(this)`。
   *
   * 三种错都在这一刻报出来，不留到运行期：
   *
   * - **重名**：两颗插件同一个 `id`。后装的那一颗不许悄悄顶掉先装的（与 `Modules.set` 同一个口径）——
   *   顶掉之后先装的那一颗登记的中间件与路由就没人认得出来是谁挂的；
   * - **缺依赖**：`requires` 里某一颗还没装。**成环也只走这一条**：装配是一条线，互相依赖的两颗谁也
   *   等不到谁，先装的那一颗就在这里报「那一颗还没装上」，两件事一句话说清；
   * - **`install` 自己抛**：原样往上抛，装配就此停下 —— 半装的根没有意义，接着往上装只会装出一棵
   *   缺一颗的根。
   *
   * 装上的 `id` 不进握手：§6.1 说模块才是挂在根上的那个具名服务（`app.<name>`），插件是装配单位。
   * 客户端看见的 `modules` 那一格报的是 `provide` 挂上的名字；再报一份 `id` 清单，就是给「装了哪些插件」
   * 造一格没有读者的线上契约（§16）。
   */
  install(plugin: Plugin): void {
    if (this.plugins.has(plugin.id)) throw new Error(`插件重名：${plugin.id}`);
    for (const need of plugin.requires ?? []) {
      if (!this.plugins.has(need)) {
        throw new Error(
          `插件「${plugin.id}」要求先装「${need}」：这一颗还没装上（要么漏装了，要么两颗互相依赖成环）`,
        );
      }
    }
    plugin.install(this);
    this.plugins.set(plugin.id, plugin);
  }

  /** 装上的插件 `id`，按装上的先后（装配期的账，不上线） */
  installed(): string[] {
    return [...this.plugins.keys()];
  }

  /**
   * 起来：先把数据根收拾到「起得来」，再把盘上那份配置、那一份定义与 MCP 那几份清单读进来。
   *
   * 次序是 `bootstrapDataRoot()` → `config.reload()`，不能倒过来，两条理由都很实：
   *
   * 1. **读坏了就没得救了。** `config.reload()` 撞上一份写坏的 JSON 是把错向上抛（它不许把上一份
   *    悄悄擦了），那台宿主当场起不来；先跑播种，坏文件先被改名留档再写回出厂那份，宿主于是总能
   *    起来，而用户原来那份还在盘上。
   * 2. **先读会读到「还没有配置」。** 一份全新的数据根没有 `config.json`：先读一遍拿到的是空表，
   *    那一份就成了这一趟运行的内存事实（首启看不到出厂端点、默认模型缺一级），要到下一次重启
   *    才对上 —— 而用户第一次打开配置界面看到的正是这个时候。
   *
   * `mcp.reload()` 排在播种之后也有一层意思：它读到的是刚播下的那份 `mcp.json`，写坏的那一份在
   * 这之前已经被改名留档，不必等第一个项目问起清单才发现。
   *
   * 播种交回的那一份里，被改名留档的坏文件折成一条全局通知推出去（见下面那一处）：恢复出厂是
   * 用户盘上的配置被换掉，stderr 那一句他看不见。
   */
  async start(): Promise<void> {
    // 库在构造那一刻就开好了（早于根）：旧格式的那一份当时已经被改名留档。这件事要在这一趟里
    // 说出来 —— 用户手里的会话全在不在了，只有通知域能把留档路径告诉他（`stderr` 那一句他看不见）。
    // 它不依赖盘上任何文件，所以排在播种之前：先把「换过库了」说清楚，再说配置那几件
    const archivedDatabase = this.store.archivedDatabase;
    if (archivedDatabase !== undefined) {
      this.notices.push(databaseArchivedNotice(archivedDatabase, this.notices.t));
    }
    const bootstrap = await bootstrapDataRoot(this.paths);
    // 播种那一趟自己只写 stderr（那是给开发者看的）；这一条是给用户的：哪一份文件读不出来、
    // 残骸叫什么 —— 旧版在恢复出厂之后回调上层去说这件事（`reference/.../ConfigManager.ts:56-58`、
    // `:96`），新仓的出口是通知域（落库、重启之后还在）。`notices` 在构造时就挂好了，它只用到
    // `store`，这里（`start()` 里）已经就位。
    // 只有真的改了名的坏文件才说：首启播种与出厂同步是每一次启动的常态，不为它们推通知
    if (bootstrap.archived.length > 0) {
      this.notices.push(configRecoveredNotice(bootstrap.archived, this.notices.t));
    }
    await this.config.reload();
    await this.definitions.load();
    await this.mcp.reload();
  }

  /**
   * 停：先把每一段活着的会话收尾，再把 MCP 的连接都断掉。
   *
   * 这个次序就是旧版 `stop()` 的次序（`reference/agents/packages/host/src/app.ts:748-800`：
   * `runtime.close()` 把**每一段活着的 Agent 都 kill 掉** → 断连接 → `server.close()` → 清发现
   * 文件 → 关库），两条理由都不许换：
   *
   * 1. **会话收尾必须在停机这一趟里做完。** 在途那一轮更早的落库只发生在「定稿」那一拍
   *    （`Session.attach()` 的 `message-finished`）：进程一退，库里那条 assistant 还是空的/旧的，
   *    重启之后用户看到的是「那半截回答丢了」。本仓此前这里只有一句 `disconnectAll()`，一段会话
   *    都不碰 —— 那半截就是那样丢的。
   * 2. **MCP 排在最后。** 收尾要中止的是执行体手上的那一轮，而那一轮正跑着的工具可能就挂在这些
   *    连接上（`call_mcp_tool`）。先断连接，那些工具收到的是「连接没了」而不是「这一轮被中止了」，
   *    收尾那一句于是写不成一条 `abort`。留着不断，stdio 起的那几个子进程与 HTTP 的长连接也没有
   *    人收 —— 宿主进程退不退得干净，看的就是最后这一行。
   *
   * 会话那一步走 `Sessions.closeAll()`（`abort` → `kill`，与 `session.close` 同一手，有上界）。
   * 幂等：收尾只做一次，第二次调用拿到的是同一句 promise（见 {@link stopping}）。
   */
  async stop(): Promise<void> {
    const inflight = this.stopping;
    if (inflight !== undefined) return inflight;

    const stopping = this.settle();
    this.stopping = stopping;
    return stopping;
  }

  /**
   * {@link stop} 的那一遍收尾：只有它调这里，于是它一辈子只跑一次。
   * ① 每一段活着的会话按 `abort` → `kill` 收尾（`Sessions.closeAll`，有上界）；
   * ② 最后断 MCP（理由见 {@link stop} 的第 2 条）。
   */
  private async settle(): Promise<void> {
    await this.sessions.closeAll();
    await this.mcpConnections.disconnectAll();
  }

  /**
   * 根上有没有这一格：域、模块、登记表都算，方法不算。
   * 「这个工具需要素材域，这台宿主有没有」那一条判据问的就是它 —— 另列一份已知域名的表，
   * 那一份与根上真实的成员迟早会漂。
   */
  has(name: string): boolean {
    const value = (this as unknown as Record<string, unknown>)[name];
    return value !== undefined && typeof value !== "function";
  }

  /** 干预：进这一阶段的动作都可以改入参、拒、短路、包裹前后 */
  pipeline(stage: StageName): { use(middleware: Middleware): void } {
    return { use: (middleware) => this.pipelines.use(stage, middleware) };
  }

  /** 观察：一件已经发生的事 */
  on(name: AppEventName, handler: EventHandler): void {
    this.events.on(name, handler);
  }

  /** 贡献：给根挂一个模块，读作 app.<名字> */
  provide(name: string, factory: (app: App) => unknown): void {
    if (this.modules.has(name)) throw new Error(`模块重名：${name}`);
    const value = factory(this);
    this.modules.set(name, value);
    (this as unknown as Record<string, unknown>)[name] = value;
  }
}
