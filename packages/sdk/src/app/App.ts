import { Assets } from "../modules/asset/Assets.js";
import { Images } from "../modules/asset/Images.js";
import { Config } from "../modules/config/Config.js";
import { Credentials } from "../modules/credential/Credentials.js";
import { bootstrapDataRoot, configRecoveredNotice } from "../modules/config/bootstrap.js";
import { registerCoreSettings } from "../modules/settings/core.js";
import { settingsFileAt } from "../modules/settings/file.js";
import { Settings, type SettingsFile } from "../modules/settings/Settings.js";
import { Definitions } from "../modules/definition/Definitions.js";
import { Events, type AppEventName, type EventHandler } from "./events.js";
import { Forms } from "../modules/form/registry.js";
import { Translations } from "../modules/translator/Translations.js";
import { Notices } from "../modules/notice/Notices.js";
import { Search } from "../modules/search/Search.js";
import { Sessions } from "../modules/session/Sessions.js";
import { databaseArchivedNotice } from "../store/archived.js";
import type { Blobs, Store } from "../store/Store.js";
import { Sources } from "../modules/workspace/Sources.js";
import { takeAppLock, type AppLock } from "./AppLock.js";
import { Workspaces } from "../modules/workspace/Workspaces.js";
import { Modules } from "./Modules.js";
import { Pipelines, type Middleware, type StageName } from "./Pipelines.js";
import type { Plugin } from "./Plugin.js";
import { Plugins } from "../plugin/Plugins.js";
import { Rows } from "./Rows.js";
import { RegistrationScope, type Undo } from "./scope.js";
import type { FactoryDocuments } from "./seed.js";
import { Models } from "../modules/models/Models.js";
import type { HostRoutes } from "../plugins/trpc/t.js";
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

export interface Paths {
  readonly dataRoot: string;

  readonly generationDir: string;

  readonly databaseFile: string;

  readonly blobDir: string;

  readonly settingsFile: string;

  readonly memoryFile: string;

  readonly pluginsDir: string;

  readonly pluginsFile: string;

  readonly agentsDir: string;

  readonly homeDir: string;

  readonly appLockFile: string;
}

export interface Versions {
  readonly host: string;
  readonly sdk: string;
  readonly core: string;
}

export const UNKNOWN_VERSIONS: Versions = { host: "unknown", sdk: "unknown", core: "unknown" };

export interface AppDeps {
  readonly store: Store;
  readonly blobs: Blobs;

  readonly settings?: SettingsFile;
  readonly paths: Paths;

  readonly seed: FactoryDocuments;

  readonly clock?: Clock;

  readonly ids?: Ids;

  readonly log?: Log;

  readonly fetch?: Fetch;

  readonly serve?: Serve;

  readonly versions?: Versions;

  readonly launcher?: boolean;
}

const SEED_PARTS = ["config", "agent", "mcp"] as const;

function seedOf(deps: AppDeps): FactoryDocuments {
  const seed = deps.seed as FactoryDocuments | undefined;
  if (seed === undefined || seed === null) {
    throw new Error("缺少 AppDeps.seed：出厂清单需由装配方提供，SDK 不会以空清单代替");
  }
  for (const part of SEED_PARTS) {
    if (seed[part] === undefined || seed[part] === null) {
      throw new Error(
        `缺少 AppDeps.seed.${part}：出厂清单需一并提供 config、agent、mcp 三份文件，当前缺少该字段`,
      );
    }
  }
  return seed;
}

export class App {
  readonly store: Store;
  readonly blobs: Blobs;
  readonly paths: Paths;

  readonly clock: Clock;

  readonly ids: Ids;

  readonly log: Log;

  readonly fetch: Fetch;

  readonly serve: Serve | undefined;

  readonly versions: Versions;

  readonly launcher: boolean;

  readonly seed: FactoryDocuments;

  readonly config: Config;

  readonly translator: Translations;
  readonly definitions: Definitions;

  readonly assets: Assets;

  readonly credentials: Credentials;

  readonly search: Search;

  private readonly imageModels: Images;
  get images(): Images | undefined {
    return this.config.imageModels.length > 0 ? this.imageModels : undefined;
  }

  readonly notices: Notices;

  readonly forms: Forms;

  readonly workspaces: Workspaces;
  readonly sessions: Sessions;

  readonly events: Events;

  readonly pipelines = new Pipelines((undo) => this.record(undo));
  readonly modules = new Modules((undo) => this.record(undo));

  readonly routes: HostRoutes[] = [];

  readonly sources = new Sources((undo) => this.record(undo));

  readonly rows = new Rows((undo) => this.record(undo));

  readonly settings: Settings;

  readonly models: Models;

  readonly plugins: Plugins;

  private readonly installedPlugins = new Map<string, Plugin>();

  private scope: RegistrationScope | undefined;

  private stopping?: Promise<void>;

  private readonly appLock: AppLock;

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

    this.settings = new Settings(
      deps.settings ?? settingsFileAt(this.paths.settingsFile),
      this.paths.settingsFile,
      this.log,
      (undo) => this.record(undo),

      (workspaceId) => this.workspaces.row(workspaceId)?.cwd,
    );
    registerCoreSettings(this.settings, this.seed.config);

    this.config = new Config(this.seed.config, this.log, this.store);

    this.translator = new Translations(this);

    this.imageModels = new Images(this.config, this.settings);

    this.definitions = new Definitions({ paths: this.paths, log: this.log, rows: this.rows });
    this.assets = new Assets(this);

    this.credentials = new Credentials(this);

    this.search = new Search(this);

    this.sessions = new Sessions(this);
    this.workspaces = new Workspaces(this);

    this.notices = new Notices(this);

    this.forms = new Forms(this);

    this.models = new Models(this);

    this.plugins = new Plugins(this);

    this.appLock = takeAppLock(this.paths, this.log);
  }

  use(plugin: Plugin): void {
    if (this.installedPlugins.has(plugin.id)) throw new Error(`插件 id 重复：${plugin.id}`);
    for (const need of plugin.requires ?? []) {
      if (!this.installedPlugins.has(need)) {
        throw new Error(
          `无法安装插件「${plugin.id}」：它依赖的插件「${need}」尚未安装（可能被遗漏，或两个插件相互依赖形成循环）`,
        );
      }
    }

    const scope = new RegistrationScope();
    this.scope = scope;

    // 装到一半抛了：路由表也要截回去。
    const routes = this.routes.length;
    try {
      plugin.install(this);
    } catch (cause) {
      this.routes.length = routes;
      scope.rollback();
      throw cause;
    } finally {
      this.scope = undefined;
    }
    this.installedPlugins.set(plugin.id, plugin);
  }

  installed(): string[] {
    return [...this.installedPlugins.keys()];
  }

  private record(undo: Undo): void {
    this.scope?.record(undo);
  }

  async start(): Promise<void> {
    const archivedDatabase = this.store.archivedDatabase;
    if (archivedDatabase !== undefined) {
      this.notices.push(databaseArchivedNotice(archivedDatabase, this.translator.t));
    }
    const bootstrap = await bootstrapDataRoot(this.paths, this.seed, {
      clock: this.clock,
      log: this.log,
    });

    if (bootstrap.archived.length > 0) {
      this.notices.push(configRecoveredNotice(bootstrap.archived, this.translator.t));
    }

    await this.plugins.start();
    await this.settings.load();
    await this.config.reload();
    await this.definitions.load();

    await this.modules.start();
  }

  async stop(): Promise<void> {
    const inflight = this.stopping;
    if (inflight !== undefined) return inflight;

    const stopping = this.settle();
    this.stopping = stopping;
    return stopping;
  }

  private async settle(): Promise<void> {
    try {
      await this.sessions.closeAll();
      await this.modules.close();
    } finally {
      this.appLock.release();
    }
  }

  has(name: string): boolean {
    const value = (this as unknown as Record<string, unknown>)[name];
    return value !== undefined && typeof value !== "function";
  }

  pipeline<K extends StageName>(stage: K): { use(middleware: Middleware<K>): void } {
    return { use: (middleware) => this.pipelines.use(stage, middleware) };
  }

  on(name: AppEventName, handler: EventHandler): void {
    this.events.on(name, handler);
  }

  module<T>(name: string): T | undefined {
    return this.modules.get<T>(name);
  }

  provide(name: string, factory: (app: App) => unknown): void {
    if (this.modules.has(name)) throw new Error(`模块名重复：${name}`);

    if (name in this) {
      throw new Error(`无法提供模块「${name}」：该名称已被占用，provide 不能覆盖已有模块`);
    }
    const value = factory(this);
    this.modules.set(name, value);
    (this as unknown as Record<string, unknown>)[name] = value;

    this.record(() => {
      delete (this as unknown as Record<string, unknown>)[name];
    });
  }
}
