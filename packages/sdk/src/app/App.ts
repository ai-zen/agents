/** 全仓唯一的上下文：域入口、四张登记表与生命周期。 */
import type { Model } from "@ai-zen/agents-core";

import { Assets } from "../asset/Assets.js";
import { Config, type ConfigFile } from "../config/Config.js";
import { Definitions } from "../definition/Definitions.js";
import { Events, type AppEventName, type EventHandler } from "../events.js";
import { Notices } from "../notice/Notices.js";
import { Sessions } from "../session/Sessions.js";
import type { Blobs, Store } from "../store/Store.js";
import { Sources } from "../workspace/Sources.js";
import { Workspaces } from "../workspace/Workspaces.js";
import { Modules } from "./Modules.js";
import { Pipelines, type Middleware, type StageName } from "./Pipelines.js";
import { Routes } from "./Routes.js";

/** 数据根下那几个固定位置。宿主与命令行读同一份 */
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
  /** 素材域：一份字节一行，字节按内容摘要落在 `blobs` 上 */
  readonly assets: Assets;
  /** 通知域：给用户看的短句子，与消息那条通道分开 */
  readonly notices: Notices;

  readonly workspaces: Workspaces;
  readonly sessions: Sessions;

  readonly events = new Events();
  readonly pipelines = new Pipelines();
  readonly modules = new Modules();
  readonly routes = new Routes();
  /** 能力的来源：按注册顺序，不排序；装配时逐个问过去 */
  readonly sources = new Sources();

  constructor(deps: AppDeps) {
    this.store = deps.store;
    this.blobs = deps.blobs;
    this.paths = deps.paths;
    this.model = deps.model;
    this.versions = deps.versions ?? UNKNOWN_VERSIONS;
    this.config = new Config(deps.config);
    this.definitions = new Definitions({ paths: this.paths });
    this.assets = new Assets(this);
    // 会话与项目互相要对方（装配要项目的活物，删项目要删会话）：把根递过去，各自在调用那一刻才取那一格
    this.sessions = new Sessions(this);
    this.workspaces = new Workspaces(this);
    // 通知挂在会话的订阅上：它也要到推那一片的那一刻才取到活物，所以放在会话之后
    this.notices = new Notices(this);
  }

  /**
   * 起来：把盘上那份配置与那一份定义读进来。
   * 这里会出什么错：漏掉这一步，配置在内存里是空的，于是每次建会话都报「没有可用模型」——
   * 而盘上那一条明明写着。
   */
  async start(): Promise<void> {
    await this.config.reload();
    await this.definitions.load();
  }

  /** 停：今天没有要拉起的后端 */
  async stop(): Promise<void> {}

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
