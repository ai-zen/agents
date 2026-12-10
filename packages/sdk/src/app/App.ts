/** 全仓唯一的上下文：域入口、四张登记表与生命周期。 */
import type { Model } from "@ai-zen/agents-core";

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
}

/**
 * 配置文件那一份读写口：启动读一次，之后显式读与写。
 * 这里会出什么错：磁盘上的改动不会自己进来，要有人显式再读一次。
 */
export interface ConfigFile {
  read(): Promise<unknown>;
  write(document: unknown): Promise<void>;
}

/**
 * 根的外部依赖：只放外部世界与可替换后端，业务算法一概不进。
 */
export interface AppDeps {
  readonly store: Store;
  readonly blobs: Blobs;
  readonly config: ConfigFile;
  readonly paths: Paths;
  /** 这台宿主用的模型；没有模型的宿主照样起得来，唤醒会话时才会报错 */
  readonly model?: Model;
}

/**
 * 全仓唯一的上下文。
 * 这里会出什么错：模块用 Pick<App, ...> 声明自己依赖哪几格，挑不到的格说明根缺一格 —— 往根上补，不许在模块内部绕。
 */
export class App {
  readonly store: Store;
  readonly blobs: Blobs;
  readonly config: ConfigFile;
  readonly paths: Paths;
  readonly model: Model | undefined;

  readonly workspaces: Workspaces;
  readonly sessions: Sessions;

  readonly events = new Events();
  readonly pipelines = new Pipelines();
  readonly modules = new Modules();
  readonly routes = new Routes();

  constructor(deps: AppDeps) {
    this.store = deps.store;
    this.blobs = deps.blobs;
    this.config = deps.config;
    this.paths = deps.paths;
    this.model = deps.model;
    this.workspaces = new Workspaces({ store: this.store });
    this.sessions = new Sessions({ store: this.store, model: this.model });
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

  /** 起来：今天没有要拉起的后端 */
  async start(): Promise<void> {}

  /** 停：同上 */
  async stop(): Promise<void> {}
}
