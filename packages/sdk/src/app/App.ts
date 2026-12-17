/** 全仓唯一的上下文：域入口、四张登记表与生命周期。 */
import { Assets } from "../asset/Assets.js";
import { Images } from "../asset/Images.js";
import { Config } from "../config/Config.js";
import { Credentials } from "../credential/Credentials.js";
import { bootstrapDataRoot, configRecoveredNotice } from "../config/bootstrap.js";
import { registerCoreSettings } from "../settings/core.js";
import { settingsFileAt } from "../settings/file.js";
import { Settings, type SettingsFile } from "../settings/Settings.js";
import { Definitions } from "../definition/Definitions.js";
import { Events, type AppEventName, type EventHandler } from "./events.js";
import { Forms } from "../form/registry.js";
import { Translations } from "./i18n/Translations.js";
import { Notices } from "../notice/Notices.js";
import { Search } from "../search/Search.js";
import { Sessions } from "../session/Sessions.js";
import { databaseArchivedNotice } from "../store/archived.js";
import type { Blobs, Store } from "../store/Store.js";
import { Sources } from "../workspace/Sources.js";
import { Workspaces } from "../workspace/Workspaces.js";
import { Modules } from "./Modules.js";
import { Pipelines, type Middleware, type StageName } from "./Pipelines.js";
import type { Plugin } from "./Plugin.js";
import { Plugins } from "../plugin/Plugins.js";
import { Rows } from "./Rows.js";
import { Routes } from "./Routes.js";
import { RegistrationScope, type Undo } from "./scope.js";
import type { FactoryDocuments } from "./seed.js";
import {
  coreIds,
  globalFetch,
  stderrLog,
  systemClock,
  type Clock,
  type Fetch,
  type Ids,
  type Log,
} from "./ports.js";
import type { Serve } from "./serve.js";

/**
 * 宿主读盘的那几个固定位置。宿主与命令行读同一份 —— 每一处都由 `host/paths.ts` 的 `pathsFor()`
 * 拼出来，这里只是那两个类型碰头的形状。
 */
export interface Paths {
  /**
   * 数据根（`AI_ZEN_DIR` / `--ai-zen-dir`，缺省 `~/.ai-zen`）。**这一格不是这一代的目录**：
   * 它是两代共用的那个根，`PRD 08-client:94` 那句「数据根缺省 `~/.ai-zen`」说的就是它。
   */
  readonly dataRoot: string;
  /**
   * 这一代自己的那一层：`<数据根>/v2`。上面那几格与下面每一个落点都在它下面。
   *
   * 为什么要有这么一格：域自己那几个层名（`skills` / `tools` / `logs` / `mcp.json` / `tools`）由各自
   * 的域说，而「它们全在 `v2/` 下」这一件事只有一处说 —— 各域拿它当基，谁都不再拼一次 `v2`。
   * 两代产品共用同一个数据根，这一层就是那条界线（`host/paths.ts` 的文件头写了全貌）。
   */
  readonly generationDir: string;
  /** 库文件：旧库不碰、不迁移 */
  readonly databaseFile: string;
  /** 字节通道的落地目录：一份字节一份文件 */
  readonly blobDir: string;
  /**
   * `config.json` 那个位置：**这一代不读也不写它**（`TRD.md` §18.3 / §18.6）—— 三份实体在库里，
   * 偏好住 `settings.json`。这一格留着只因为客户端那四份用例台面拿它的 `dirname` 算这一代的目录
   * （`cli`）：谁再往这里读写一份 `config.json`，就是又把那一份读回来了。
   */
  readonly configFile: string;
  /** 用户能改的偏好那一份（`TRD.md` §18.3）：一份数据根一份 */
  readonly settingsFile: string;
  /**
   * 用户级记忆那一份（`<这一代>/memory/memory.md`）：一份数据根一份 md，只有这一层。
   *
   * 它不是偏好，所以不进 `settings.json`（`TRD.md` §18.6）：它与 `agents/*.json` 并列，是数据根下
   * 一份人可编辑的 md。宿主只在「一段人开的会话拿到它那份初始记忆」那一刻读它一次（`session/memory.ts`）。
   */
  readonly memoryFile: string;
  /**
   * 用户插件那一层（`TRD.md` §6.6）：`<这一代>/plugins/`，一个子目录一颗插件，目录名就是它的 `id`。
   * 只有这一层 —— 不分用户级 / 项目级；没有插件时这个目录不建。
   */
  readonly pluginsDir: string;
  /**
   * 启停状态那一份（`TRD.md` §6.6）：宿主所有，只记被停用的 `id`。
   * 与 `settings.json` 同层、同一套写法（临时文件 + rename），不进设置那一域。
   */
  readonly pluginsFile: string;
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
  /**
   * 设置那一份的读写口（`TRD.md` §18.3）：**交的是那份文本**，解析与只改一格的写回都在 `Settings` 里。
   * 不给就用 `<数据根>/settings.json` 那一份（`settings/file.ts`）—— 与 `clock` / `log` / `fetch` 同一条。
   */
  readonly settings?: SettingsFile;
  readonly paths: Paths;
  /**
   * 出厂清单：这一套「一份全新数据根该长成什么样」的那几份文件（出厂目录三份清单 / 出厂定义 /
   * 出厂 `mcp.json` / 出厂 `config.json` 文档）。
   *
   * `TRD.md §12`：它是**默认实现**，与业务隔离 —— 只能在构造时注入，不得直接引用。于是交进来的这一份
   * 就是唯一的来源：播种写它（`config/bootstrap.ts`）、出厂目录那三份与库里的合并（`models/catalog.ts`）、
   * 偏好那十格的默认从它取（`settings/core.ts`）、恢复出厂换回它（`config/models.ts`、`definition/edits.ts`）。
   *
   * **必给**（与其余几格一样，只有 `versions` 可选）：SDK 不内置一份「空出厂」顶上 —— 少交这一格是
   * 装配错了，构造那一刻就报（见 `App` 的构造器），而不是让一台没有出厂清单的宿主起来、等到首启
   * 播种时才表现成「用户没配过任何东西」。
   */
  readonly seed: FactoryDocuments;
  /**
   * 时钟（`TRD.md §3.2`）：全仓只有这一处读「现在几点」。不给就用系统钟（`systemClock`）。
   */
  readonly clock?: Clock;
  /**
   * id 的来源（`TRD.md §3.2`）：行、消息、表单、通知的 id 都问它。不给就用内核那一串（`coreIds`）。
   */
  readonly ids?: Ids;
  /**
   * 日志（`TRD.md §3.2`）：一条一行、两档。不给就写 stderr（`stderrLog`）—— 那是搬进根之前的行为。
   */
  readonly log?: Log;
  /**
   * 出网（`TRD.md §3.2`）：整份网络出口。不给就是进程里那个 `fetch`（`globalFetch`）。
   */
  readonly fetch?: Fetch;
  /**
   * 监听那一格（`TRD.md §3.2`）：起一条 ws 服务、把路由挂上去。
   *
   * 与上五格不同的是 **sdk 不内置默认实现**：别的几格一句话就能给（系统钟、内核那串 id、stderr、
   * 进程里那个 `fetch`），而 ws 那一台要把 `ws` 拖进包根 —— 那正是包根不该有的依赖（`server-client`
   * 那一份注释说的同一件事）。所以它是 `ws` 实现自己的选择：`packages/host` 交 `wsServe()`，
   * 只在进程里跑、从不起服务的根（用例、自验脚本）不交，`listen()` 那一刻报缺格。
   */
  readonly serve?: Serve;
  /**
   * 这一份构建是哪个版本：宿主自报的那一格。不给就是三格 `unknown`。
   */
  readonly versions?: Versions;
  /**
   * 这台机器上有没有人能在装完包之后把它重新拉起来：起宿主的那一处说得出来（`serve --launcher`
   * 由启动方式声明），根自己不知道 —— 不带外人的启动方式默认是 `false`。
   * `host.initialize` 的 `launcher` 那一格报的就是它，客户端据此决定远端升不升得动。
   */
  readonly launcher?: boolean;
}

/**
 * 出厂清单那四份文件的名字。必给的四格写在一处，缺哪一格的那一句错因此在同一个地方说得清。
 */
const SEED_PARTS = ["config", "agent", "subAgent", "mcp"] as const;

/**
 * 核一遍交进来的那一格：四份文件必须都在。
 *
 * 这一步故意放在构造那一刻：TS 那一侧由类型挡，而 JS 调用方（脚本、别人装配的根）绕过类型 —— 让它
 * 等到首启播种才发现「没有出厂清单」，那时的表象是「这台宿主什么都没播」，而真正的原因是装配少了
 * 一格。错就要报在装配那一刻，而不是在它造成的第一个现象里。
 */
function seedOf(deps: AppDeps): FactoryDocuments {
  const seed = deps.seed as FactoryDocuments | undefined;
  if (seed === undefined || seed === null) {
    throw new Error(
      "AppDeps.seed 必给：出厂清单是装配方交进来的（TRD.md §12），sdk 不内置一份空的顶上",
    );
  }
  for (const part of SEED_PARTS) {
    if (seed[part] === undefined || seed[part] === null) {
      throw new Error(
        `AppDeps.seed.${part} 必给：出厂清单是四份文件一起交的（config / agent / subAgent / mcp），这一格缺了`,
      );
    }
  }
  return seed;
}

/**
 * 全仓唯一的上下文。
 * 这里会出什么错：模块用 Pick<App, ...> 声明自己依赖哪几格，挑不到的格说明根缺一格 —— 往根上补，不许在模块内部绕。
 */
export class App {
  readonly store: Store;
  readonly blobs: Blobs;
  readonly paths: Paths;
  /**
   * 时刻的唯一来源（`TRD.md §3.2`）：写进行的那两格、缓存的判据都问它。
   * 换成一格而不是就地 `Date.now()`：用例要给定时刻，产品也不必跟着跑它的那台机器的钟走。
   */
  readonly clock: Clock;
  /**
   * id 的唯一来源（`TRD.md §3.2`）：新造的行、消息、表单与通知都问它。
   * 内核自己造的那几个（执行体的 id、投递时没给 id 的收信箱条目）不归这里 —— 那是 core 自己的一格。
   */
  readonly ids: Ids;
  /**
   * 日志的唯一出口（`TRD.md §3.2`、`§8` 的工具那一格）：诊断那一行只从这里出去。
   *
   * 搬进根之前它是几十处 `process.stderr.write`，散在各个域里；现在每一处都是 `app.log.warn` /
   * `app.log.error`，写到哪儿由装配方决定（默认 stderr）。
   */
  readonly log: Log;
  /**
   * 出网那一格（`TRD.md §3.2`）：素材上传、模型的两趟、生成图片都从这里发。
   * 搬进根之前它们是直接的全局 `fetch`。
   */
  readonly fetch: Fetch;
  /**
   * ws 那一层（`TRD.md §3.2`）：`server/trpc.ts` 的 `listen()` 只问它，不认识 ws 实现。
   * 装配方不交就没有这一格 —— 起服务那一刻报「缺这一格」，不是在这里替谁造一台。
   */
  readonly serve: Serve | undefined;
  /** 这一份构建自报的三个版本号；没给就是三格 `unknown` */
  readonly versions: Versions;
  /** 这台机器上有没有人能在装完包之后把它重新拉起来（`AppDeps.launcher`，没给就是 `false`） */
  readonly launcher: boolean;
  /**
   * 交进来的那一份出厂清单（`TRD.md §12` 的默认实现）。
   *
   * 业务那几处（`config/`、`definition/`）只从这一格取，一行都不 import 出厂清单的正文 —— 换一套出厂
   * 清单改的是装配方交进来的那一份，业务代码一格不动。这一格在构造那一刻就核过（`seedOf`）。
   */
  readonly seed: FactoryDocuments;

  /**
   * 配置域：端点、模型、图片模型那三份实体数据（出厂那几条在代码里，用户自建的在库里）。
   *
   * 偏好那几格不在这里：它们归 `app.settings`（`TRD.md` §18）。
   */
  readonly config: Config;
  /**
   * 文案域（`TRD.md` §3.1 的域表）：`app.translator.t(中文, params?)` 是全仓唯一的那一句翻译口。
   *
   * 语言在**每一次调用**时从 `settings.language` 现读（`app/i18n/Translations.ts`），所以设置里改完
   * 语言之后落库的下一句就是新语言 —— 这一格不是快照，不许包成静态的。
   *
   * 造在设置之后：它只读设置那一格（与一个日志去处），不碰库、不碰盘。
   */
  readonly translator: Translations;
  readonly definitions: Definitions;
  /** 素材域：一份字节一行，字节按内容摘要落在 `blobs` 上 */
  readonly assets: Assets;
  /**
   * 凭证域（`TRD.md` §3.1 的域表）：本机那一串与分发给别的设备的那几串。
   * 明文只交一次、库里只存 SHA-256 —— 那一半在域的 `create` / `verify` 里，根这一格只是入口。
   */
  readonly credentials: Credentials;
  /**
   * 搜索域（`TRD.md` §3.1 的域表）：两条读过程（`search.messages` / `search.sessions`）的实现就在这一格
   * 后面（`search/Search.ts`），过程那一侧只剩形状与过线的那一次折叠。
   *
   * 它只认存储那一组（`store.search`），所以造在库之后、会话之前就够了。放在根上而不是过程表里：
   * 想搜库的不止线上那两条（脚本、将来的 MCP 工具），它们该问同一格，而不是各抄一遍 `keywordOf`
   * 与空关键词的判据。
   */
  readonly search: Search;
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
   * 它在根上而不是某个模块里：往它里面出表的不止交接那一处（MCP elicitation 也落在它上面，
   * `plugins/mcp/McpElicitation.ts`），
   * 而读它的是会话那条流（`_form` 那一片）与两条过程 —— 三处都得看得见同一本账。
   */
  readonly forms: Forms;

  readonly workspaces: Workspaces;
  readonly sessions: Sessions;

  /**
   * 事实总线（`§5`）：观察用，订阅本身就是订阅。造在构造器里而不是字段初始化处 —— 它要一个日志去处
   * （观察者抛错时那一行），而字段初始化跑在构造器体之前，那时 `this.log` 还没定下来。
   */
  readonly events: Events;
  /**
   * 七张登记表各拿 `record` 那一格：装配一颗插件的那一趟里（{@link install}）它们每登一样就记一笔撤销，
   * 那一趟抛了就按反序撤干净。不在那一趟里（核心自己登记那十格）`record` 是无操作。
   */
  readonly pipelines = new Pipelines((undo) => this.record(undo));
  readonly modules = new Modules((undo) => this.record(undo));
  readonly routes = new Routes((undo) => this.record(undo));
  /** 能力的来源：按注册顺序，不排序；装配时逐个问过去 */
  readonly sources = new Sources((undo) => this.record(undo));
  /**
   * 模块认领的行扩展格（`TRD.md` §4.2）：插件第五个口，`rows.claim(entity, cells)`。
   * 行过线时由 `session/records.ts` 按这里的认领把 `ext` 里那几格抬到顶格。
   */
  readonly rows = new Rows((undo) => this.record(undo));
  /**
   * 设置这一域（`TRD.md` §18）：一份内置设置对象 + 一件登记表 + 一份 `settings.json`。
   *
   * 核心自己那十格在构造那一刻登记（`settings/core.ts`）；模块在 `install` 里登记自己那几格（
   * `app.settings.register(entry)`）—— 装配在前、读盘在后（`start()` 那一趟），所以第一趟读盘时表已经满了。
   */
  readonly settings: Settings;
  /**
   * 用户插件那一域（`TRD.md` §6.6）：发现、启停与本次启动装上了哪几颗。
   *
   * 插件目录只有一层（`paths.pluginsDir`），一颗也不在时那个目录不建；装 / 不装只发生在 `start()`
   * 那一趟（{@link Plugins.start}）—— 运行期不停用也不热装。
   */
  readonly plugins: Plugins;
  /** 装上的插件：按装上的先后，`id` 唯一（{@link install}） */
  private readonly installedPlugins = new Map<string, Plugin>();
  /**
   * 正开着的那一趟安装（{@link install}）：七张登记表每加一样就记一笔到它身上。
   *
   * 为什么是一次一趟而不是一个常设对象：撤销只在 `install` 抛了的那一条路上用得上，两趟安装之间
   * 攒下来的撤销没人调，那些闭包只会把已经登记进去的东西拉住不放。
   */
  private scope: RegistrationScope | undefined;

  /**
   * 在途的那一次收尾：第二次 `stop()` 拿到的是**同一句 promise**，不会从头再拆一遍已经拆掉的东西。
   * 这不是防御性编程，是一个真实的窗口：`host.shutdown` 与信号各自排在事件循环上，先到的那一句
   * 做、后到的那一句等（旧版同一个做法，`reference/agents/packages/host/src/app.ts:757-765`）。
   */
  private stopping?: Promise<void>;

  constructor(deps: AppDeps) {
    this.seed = seedOf(deps);
    this.store = deps.store;
    this.blobs = deps.blobs;
    this.paths = deps.paths;
    this.clock = deps.clock ?? systemClock;
    this.ids = deps.ids ?? coreIds;
    this.log = deps.log ?? stderrLog;
    this.fetch = deps.fetch ?? globalFetch;
    this.serve = deps.serve;
    this.versions = deps.versions ?? UNKNOWN_VERSIONS;
    this.launcher = deps.launcher ?? false;
    this.events = new Events(this.log, (undo) => this.record(undo));
    // 设置对象先立起来（核心那十格在构造那一瞬登记）：配置域偏好的旧读口与文案那一格都从它取。
    // 读盘不在这一趟 —— `start()` 里那个位置（先播种，再读）
    this.settings = new Settings(
      deps.settings ?? settingsFileAt(this.paths.settingsFile),
      this.paths.settingsFile,
      this.log,
      (undo) => this.record(undo),
      // 项目那一份按 `workspaces` 的 `cwd` 取（`<项目>/.ai-zen/settings.json`）：设置这一域不认识项目，
      // 只认这一格 —— 认不出的项目 id 交回 `undefined`，它据此报 `not-found`
      (workspaceId) => this.workspaces.row(workspaceId)?.cwd,
    );
    registerCoreSettings(this.settings, this.seed.config);
    // 配置域只认库里那三组与注入的出厂清单（偏好那半边归 `settings`，那一格已经立起来了）
    this.config = new Config(this.seed.config, this.log, this.store);
    // 文案那一格只读配置与日志：造在配置之后、通知与表单之前（那两处的翻译口都从这一格取）。
    // 构造器里只装一句「到时候问谁」，不含任何一处语言的值
    this.translator = new Translations(this);
    // `app.images` 后面那一份（配了图片模型时由 getter 交出去）：它只读配置，所以在配置之后造
    this.imageModels = new Images(this.config, this.settings);
    // 定义行那一袋扩展格按认领表读（`app.rows`）：这里递的是登记表本身，插件装上之前它是空的 ——
    // 所以定义要等插件装完之后才读（`start()` 那一趟），那正是装配的次序
    this.definitions = new Definitions({ paths: this.paths, log: this.log, rows: this.rows });
    this.assets = new Assets(this);
    // 凭证只读库（不读盘、不读配置），所以在库之后、会话之前造就够了
    this.credentials = new Credentials(this);
    // 搜索只读库（不读配置、不读盘），所以在库之后、会话之前造就够了
    this.search = new Search(this);
    // 会话与项目互相要对方（装配要项目的活物，删项目要删会话）：把根递过去，各自在调用那一刻才取那一格
    this.sessions = new Sessions(this);
    this.workspaces = new Workspaces(this);
    // 通知挂在会话的订阅上：它也要到推那一片的那一刻才取到活物，所以放在会话之后。
    // 它的翻译口从根上那一格取（`app.translator`），那一格造在配置之后、这里之前
    this.notices = new Notices(this);
    // 表单也挂在会话的订阅上（`_form` 那一片），理由同上；它的翻译口也从根上那一格取
    this.forms = new Forms(this);
    // 用户插件那一域：这一趟只造出那个对象，扫目录与 `install` 在 `start()` 里（`TRD.md` §6.6）
    this.plugins = new Plugins(this);
    // 能力来源与插件**不在这里登记**：`TRD.md` §12 说插件清单是宿主的产品决定，
    // 而来源的先后就是产品次序（`Sources` 去重是后注册者胜，账 5.15 的「内置最弱」靠的就是这一条）。
    // 所以 `App` 一个插件都不装 —— 谁装配这颗根，谁在自己的清单里按次序装（`packages/host/src/index.ts`）。
    //
    // 这里会出什么错：为了让用例或脚本方便，在这里补一句 `install(某颗)`。那一句会让「这台宿主有哪些
    // 能力」重新变成 sdk 的暗决定，而产品清单上少装一颗也不会有人发现。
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
    if (this.installedPlugins.has(plugin.id)) throw new Error(`插件重名：${plugin.id}`);
    for (const need of plugin.requires ?? []) {
      if (!this.installedPlugins.has(need)) {
        throw new Error(
          `插件「${plugin.id}」要求先装「${need}」：这一颗还没装上（要么漏装了，要么两颗互相依赖成环）`,
        );
      }
    }
    // `install` 只许做登记（七张口加 `app.module()` 读），所以这一趟里加进去的都能按反序撤回来。
    // 它抛了就把这一颗登过的撤掉再原样上抛 —— 一颗插件自己装坏了，而其余照跑（用户插件的处置在
    // `plugin/Plugins.ts` 那一层：那一层接住、点名、接着装下一颗）。
    //
    // 这里会出什么错：`install` 里写不可撤的副作用（写盘、起定时器、开连接、改库里数据）。
    // 它们在抛出之前已经发生了，下面那几行撤不回来。
    const scope = new RegistrationScope();
    this.scope = scope;
    try {
      plugin.install(this);
    } catch (cause) {
      scope.rollback();
      throw cause;
    } finally {
      // 安装不嵌套（一颗插件的 `install` 里不再 `install` 另一颗），所以这一格只有这一趟
      this.scope = undefined;
    }
    this.installedPlugins.set(plugin.id, plugin);
  }

  /** 装上的插件 `id`，按装上的先后（装配期的账，不上线） */
  installed(): string[] {
    return [...this.installedPlugins.keys()];
  }

  /** 七张登记表把撤销动作记到正开着的那一趟安装上（不在那一趟里就什么都不记，见 {@link scope}） */
  private record(undo: Undo): void {
    this.scope?.record(undo);
  }

  /**
   * 起来：先把数据根收拾到「起得来」，再把偏好那一份、库里那三组实体与那一份定义读进来，最后让各
   * 模块自己准备。
   *
   * 模块那一档排在最后：`Modules.start()` 把「服务上写着 `start()`」的那几个按挂上去的次序等一遍。
   * 模块自己的准备归模块自己 —— 今天只有一件：不依赖项目的那两层配置文件先读一遍，写坏的那份在启动
   * 那一刻就说出来。与 `stop()` 那一头的 `Modules.close()` 是一条轴的两头。
   *
   * 次序是 `bootstrapDataRoot()` → 读盘那三格，不能倒过来，两条理由都很实：
   *
   * 1. **读坏了就没得救了。** 一份写坏的定义与 `mcp.json` 先跑播种就会被改名留档再写回出厂那份，
   *    宿主于是总能起来，而用户原来那份还在盘上。
   * 2. **先读会读到「还没有播种」。** 一份全新的数据根的 `agents/default.json` 是这一趟才落下去的：
   *    先读一遍拿到的是空的那一份，要到下一次重启才对上。
   *
   * 播种交回的那一份里，被改名留档的坏文件折成一条全局通知推出去（见下面那一处）：恢复出厂是
   * 用户盘上的文件被换掉，stderr 那一句他看不见。
   */
  async start(): Promise<void> {
    // 库在构造那一刻就开好了（早于根）：旧格式的那一份当时已经被改名留档。这件事要在这一趟里
    // 说出来 —— 用户手里的会话全在不在了，只有通知域能把留档路径告诉他（`stderr` 那一句他看不见）。
    // 它不依赖盘上任何文件，所以排在播种之前：先把「换过库了」说清楚，再说配置那几件
    const archivedDatabase = this.store.archivedDatabase;
    if (archivedDatabase !== undefined) {
      this.notices.push(databaseArchivedNotice(archivedDatabase, this.translator.t));
    }
    const bootstrap = await bootstrapDataRoot(this.paths, this.seed, {
      clock: this.clock,
      log: this.log,
    });
    // 播种那一趟自己只写 stderr（那是给开发者看的）；这一条是给用户的：哪一份文件读不出来、
    // 残骸叫什么 —— 旧版在恢复出厂之后回调上层去说这件事（`reference/.../ConfigManager.ts:56-58`、
    // `:96`），新仓的出口是通知域（落库、重启之后还在）。`notices` 在构造时就挂好了，它只用到
    // `store`，这里（`start()` 里）已经就位。
    // 只有真的改了名的坏文件才说：首启播种与出厂同步是每一次启动的常态，不为它们推通知
    if (bootstrap.archived.length > 0) {
      this.notices.push(configRecoveredNotice(bootstrap.archived, this.translator.t));
    }
    // 用户插件在读完偏好与定义**之前**装（`TRD.md` §6.6）：它们在 `install` 里登记设置格与行认领，
    // 而这两样都在后面那两趟读盘里查表 —— 排在后面的话，第一趟读盘看不见它们
    await this.plugins.start();
    await this.settings.load();
    await this.config.reload();
    await this.definitions.load();
    // 模块那一档最后：它们读的是刚播下、刚读好的这一份世界（例如不依赖项目的那两层配置）
    await this.modules.start();
  }

  /**
   * 停：先把每一段活着的会话收尾，再让每个模块收自己的尾。
   *
   * 这个次序就是旧版 `stop()` 的次序（`reference/agents/packages/host/src/app.ts:748-800`：
   * `runtime.close()` 把**每一段活着的 Agent 都 kill 掉** → 断连接 → `server.close()` → 清发现
   * 文件 → 关库），两条理由都不许换：
   *
   * 1. **会话收尾必须在停机这一趟里做完。** 在途那一轮更早的落库只发生在「定稿」那一拍
   *    （`Session.attach()` 的 `message-finished`）：进程一退，库里那条 assistant 还是空的/旧的，
   *    重启之后用户看到的是「那半截回答丢了」。本仓此前这里只有一句 `disconnectAll()`，一段会话
   *    都不碰 —— 那半截就是那样丢的。
   * 2. **模块排在最后。** 收尾要中止的是执行体手上的那一轮，而那一轮正跑着的工具可能就挂在这些
   *    模块握着的东西上（一条连接、一个子进程）。先收模块的话，那些工具收到的是「连接没了」而不是
   *    「这一轮被中止了」，收尾那一句于是写不成一条 `abort`；反过来，模块不收，它起的那些子进程与
   *    长连接就没有人收 —— 宿主进程退不退得干净，看的就是最后这一行。
   *
   * 收模块那一步走 `Modules.close()`：核心不认识任何一个模块名（§9 末句），它只把「服务上写着
   * `close()`」的那几个按反序等一遍，要收什么由模块自己决定。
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
   * ② 最后让各模块收自己的尾（理由见 {@link stop} 的第 2 条）。
   */
  private async settle(): Promise<void> {
    await this.sessions.closeAll();
    await this.modules.close();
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

  /**
   * 干预：进这一阶段的动作都可以改入参、拒、短路、包裹前后。
   *
   * `stage` 是泛型的那一格，中间件的入参类型跟着它走：写 `pipeline("innerLoopStart")` 拿到的就是
   * `InnerLoopContext`，不必自己标一次、也不必转型。选错阶段时编译期就红 —— 这与「中间件挂错档、
   * 运行期一声不响」是两件事。
   */
  pipeline<K extends StageName>(stage: K): { use(middleware: Middleware<K>): void } {
    return { use: (middleware) => this.pipelines.use(stage, middleware) };
  }

  /** 观察：一件已经发生的事 */
  on(name: AppEventName, handler: EventHandler): void {
    this.events.on(name, handler);
  }

  /**
   * 取一个模块的服务：装上了就是那一个对象，没装上就是 `undefined`。
   *
   * 这是模块之间互相取服务的**唯一**口，也是核心取模块的唯一口（`TRD.md` §9：挂模块只有一个口
   * `app.provide`，模块的类型由模块自己导出，核心只认这个容器）。三件事写在这里：
   *
   * - **名字是一串字符，不是根上的一格**：`App` 不为哪个模块开字段。开一个 `readonly <模块名>: …`
   *   那样的格子，等于把「这台宿主装了哪些能力」重新变成 sdk 的暗决定 —— 没装那一颗的宿主也带着那一格，
   *   而它身后没有任何东西；
   * - **`T` 由取的一方填**，填的必须是模块自己导出的那个类型（插件包里 `plugins/<名字>/`）。核心不
   *   `import` 任何模块的类型，也不替谁说那个对象长什么样；
   * - **`undefined` 就是一个答案**：这台宿主没装那一颗，于是它的服务、它那组路由都不存在（§9 末句）。
   *   取的一方要按这个事实回答（「这台宿主没有它」），不许把它当成「装了但没准备好」接着等。
   *
   * 真正的服务对象指向同一份：`provide` 挂上去的那一个就是这里取回来的那一个，两处不是两份。
   */
  module<T>(name: string): T | undefined {
    return this.modules.get<T>(name);
  }

  /**
   * 贡献：给根挂一个模块，读作 app.<名字>。
   *
   * 两处一起写：模块表（握手那一格报的就是它）与根上那一格（`has("<名字>")` 与 `app.<名字>` 读它）。
   * 服务上写着 `close()` 的，`stop()` 的最后一步会等它跑完（`Modules.close`）；写着 `start()` 的，
   * `start()` 的最后一步会等它跑完（`Modules.start`）—— 准备与收尾都归模块自己，核心只负责在那一刻
   * 叫它一下。
   */
  provide(name: string, factory: (app: App) => unknown): void {
    if (this.modules.has(name)) throw new Error(`模块重名：${name}`);
    // 根上已有的格也不是没人占的：一个写错名字的 `provide("settings")` 把设置那一域顶掉之后，
    // 读到的是插件的对象而宿主自己那一份还在、两边对不上；而根上的域与登记表本就不是模块的名字。
    // 这里用 `in` 而不是 `has()`：方法（`install` / `start`）也是根上的格，顶掉它们照样把宿主弄坏
    if (name in this) {
      throw new Error(`模块名「${name}」已经占着根上那一格：provide 不许顶掉它`);
    }
    const value = factory(this);
    this.modules.set(name, value);
    (this as unknown as Record<string, unknown>)[name] = value;
    // 两处一起撤：模块表一格（`Modules.set` 自己记了）与根上这一格。只撤一处的话，
    // `has()` 说没装而 `app.<name>` 还在（或者反过来）
    this.record(() => {
      delete (this as unknown as Record<string, unknown>)[name];
    });
  }
}
