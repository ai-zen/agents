/** 全仓唯一的上下文：域入口、四张登记表与生命周期。 */
import type { Model, Tool } from "@ai-zen/agents-core";

import { Config, type ConfigFile } from "../config/Config.js";
import { Definitions } from "../definition/Definitions.js";
import { Events, type AppEventName, type EventHandler } from "../events.js";
import { Sessions } from "../session/Sessions.js";
import type { Blobs, Store } from "../store/Store.js";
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
 * 根的外部依赖：只放外部世界与可替换后端，业务算法一概不进。
 */
export interface AppDeps {
  readonly store: Store;
  readonly blobs: Blobs;
  /** 配置文件的读写口；读进来的那一份由 `App.config` 持有 */
  readonly config: ConfigFile;
  readonly paths: Paths;
  /**
   * 这台宿主用的模型：只在配置一个键都没有读进来时兜底（指向一份空数据根的宿主就是这样），
   * 不再是主路 —— 有配置时模型由配置里那三级解析出来。
   */
  readonly model?: Model;
  /**
   * 每一段会话手上那几把工具。
   * 这是装配那一笔之前的临时缝：来源发现、候选与三道筛还没搬，今天这一段宿主里的工具全部一样；
   * 搬完之后它是各人各一份算出来的，而不是根上这一个数组。
   */
  readonly tools?: readonly Tool[];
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
  readonly tools: readonly Tool[];

  readonly config: Config;
  readonly definitions: Definitions;

  readonly workspaces: Workspaces;
  readonly sessions: Sessions;

  readonly events = new Events();
  readonly pipelines = new Pipelines();
  readonly modules = new Modules();
  readonly routes = new Routes();

  constructor(deps: AppDeps) {
    this.store = deps.store;
    this.blobs = deps.blobs;
    this.paths = deps.paths;
    this.model = deps.model;
    this.tools = deps.tools ?? [];
    this.config = new Config(deps.config);
    this.definitions = new Definitions({ paths: this.paths });
    // 会话先装配：删项目要把会话逐段删掉，那一条路在会话域里
    this.sessions = new Sessions({
      store: this.store,
      model: this.model,
      tools: this.tools,
      config: this.config,
      definitions: this.definitions,
    });
    this.workspaces = new Workspaces({ store: this.store, sessions: this.sessions });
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
