import { CORE_VERSION } from "@ai-zen/agents-core";

import { bootstrapDataRoot, configRecoveredNotice } from "../plugins/config/bootstrap.js";
import type { Notices } from "../plugins/notice/Notices.js";
import type { Sessions } from "../plugins/session/Sessions.js";
import { databaseArchivedNotice } from "../store/archived.js";
import type { Blobs, Store } from "../store/Store.js";
import { Sources, type DomainName } from "../plugins/workspace/Sources.js";
import { takeAppLock, type AppLock } from "./AppLock.js";
import type { Workspaces } from "../plugins/workspace/Workspaces.js";
import { Pipelines, type Middleware, type StageName } from "./Pipelines.js";
import { describe } from "./document.js";
import { HostError } from "./errors.js";
import { Events, type AppEventName, type EventHandler } from "./events.js";
import type { Forms } from "../plugins/form/registry.js";
import type { Plugin } from "./Plugin.js";
import { Plugins } from "../plugin/Plugins.js";
import { Rows } from "./Rows.js";
import { RegistrationScope, type Undo } from "./scope.js";
import type { FactoryDocuments } from "./seed.js";
import type { Assets } from "../plugins/asset/Assets.js";
import type { Images } from "../plugins/asset/Images.js";
import type { Config } from "../plugins/config/Config.js";
import type { Definitions } from "../plugins/definitions/Definitions.js";
import type { Models } from "../plugins/models/Models.js";
import type { Settings } from "../plugins/settings/Settings.js";
import { AssetPlugin } from "../plugins/asset/index.js";
import { ConfigPlugin } from "../plugins/config/index.js";
import { CredentialsPlugin } from "../plugins/credentials/index.js";
import { DefinitionsPlugin } from "../plugins/definitions/index.js";
import { FileBlobsPlugin } from "../plugins/file-blobs/index.js";
import { FormPlugin } from "../plugins/form/index.js";
import { ModelsPlugin } from "../plugins/models/index.js";
import { NoticePlugin } from "../plugins/notice/index.js";
import { SearchPlugin } from "../plugins/search/index.js";
import { SessionPlugin } from "../plugins/session/index.js";
import { SettingsPlugin } from "../plugins/settings/index.js";
import { SqliteStorePlugin } from "../plugins/sqlite-store/index.js";
import { WorkspacePlugin } from "../plugins/workspace/index.js";
import type { AcpServe } from "../plugins/acp/AcpServe.js";
import type { AsyncTasks } from "../plugins/async-tasks/AsyncTasks.js";
import type { Credentials } from "../plugins/credentials/Credentials.js";
import type { Guard } from "../plugins/guard/Guard.js";
import type { Handoff } from "../plugins/handoff/Handoff.js";
import type { Mcp } from "../plugins/mcp/Mcp.js";
import type { Search } from "../plugins/search/Search.js";
import type { TrpcServe } from "../plugins/trpc/TrpcServe.js";
import type { Upgrades } from "../plugins/upgrades/Upgrades.js";
import type { HostRoutes } from "../plugins/trpc/t.js";
import { factoryDocuments } from "../factory/index.js";
import { Translations } from "./translator/Translations.js";
import { SDK_VERSION } from "./version.js";
import { MissingServiceError, SERVICE_NAMES, type ServiceName } from "./services.js";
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

export { SERVICE_NAMES, serviceOf } from "./services.js";
export type { ServiceName } from "./services.js";

export function builtinPlugins(): Plugin[] {
  return [
    new SqliteStorePlugin(),
    new FileBlobsPlugin(),
    new SettingsPlugin(),
    new ConfigPlugin(),
    new DefinitionsPlugin(),
    new SearchPlugin(),
    new CredentialsPlugin(),
    new AssetPlugin(),
    new FormPlugin(),
    new ModelsPlugin(),
    new NoticePlugin(),
    new SessionPlugin(),
    new WorkspacePlugin(),
  ];
}

interface InstalledPlugin {
  readonly plugin: Plugin;
  readonly undo: Undo;
}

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

  readonly logs: string;

  readonly hostFile: string;
  readonly tokenFile: string;

  readonly versionPinFile: string;

  readonly relayIdFile: string;

  readonly relayKeyFile: string;
}

export interface Versions {
  readonly host: string;
  readonly sdk: string;
  readonly core: string;
}

export interface AppDeps {
  readonly paths: Paths;

  readonly seed?: FactoryDocuments;

  readonly clock?: Clock;

  readonly ids?: Ids;

  readonly log?: Log;

  readonly fetch?: Fetch;

  readonly versions?: Versions;

  readonly launcher?: boolean;

  /** 预装插件里不装的 id。 */
  readonly without?: readonly string[];
}

export class App {
  private storeService: Store | undefined;

  private blobsService: Blobs | undefined;

  private settingsService: Settings | undefined;

  private configService: Config | undefined;

  private definitionsService: Definitions | undefined;

  private assetsService: Assets | undefined;

  private imagesService: Images | undefined;

  private formsService: Forms | undefined;

  private modelsService: Models | undefined;

  private noticesService: Notices | undefined;

  private sessionsService: Sessions | undefined;

  private workspacesService: Workspaces | undefined;

  readonly paths: Paths;

  readonly clock: Clock;

  readonly ids: Ids;

  readonly log: Log;

  readonly fetch: Fetch;

  readonly versions: Versions;

  readonly launcher: boolean;

  readonly seed: FactoryDocuments;

  readonly translator: Translations;

  readonly events: Events;

  readonly pipelines = new Pipelines((undo) => this.record(undo));

  readonly routes: HostRoutes[] = [];

  readonly sources = new Sources((undo) => this.record(undo));

  readonly rows = new Rows((undo) => this.record(undo));

  readonly plugins: Plugins;

  credentials?: Credentials;
  search?: Search;
  handoff?: Handoff;
  guard?: Guard;
  mcp?: Mcp;
  upgrades?: Upgrades;
  acp?: AcpServe;
  trpc?: TrpcServe;
  tasks?: AsyncTasks;

  get serviceNames(): string[] {
    return SERVICE_NAMES.filter((name) => this.hasService(name));
  }

  private readonly registeredPlugins = new Map<string, Plugin>();

  private readonly installedPlugins = new Map<string, InstalledPlugin>();

  private started = false;

  private scope: RegistrationScope | undefined;

  private stopping?: Promise<void>;

  private appLock: AppLock | undefined;

  constructor(deps: AppDeps) {
    this.seed = deps.seed ?? factoryDocuments();
    this.paths = deps.paths;
    this.clock = deps.clock ?? systemClock;
    this.ids = deps.ids ?? coreIds;
    this.log = deps.log ?? stderrLog;
    this.fetch = deps.fetch ?? globalFetch;
    this.versions = deps.versions ?? {
      host: "unknown",
      sdk: SDK_VERSION,
      core: CORE_VERSION,
    };
    this.launcher = deps.launcher ?? false;
    this.events = new Events(
      this.log,
      (undo) => this.record(undo),
      (text, params) => this.translator.t(text, params),
    );

    this.translator = new Translations(this);

    this.plugins = new Plugins(this);

    const skipped = new Set(deps.without ?? []);
    for (const plugin of builtinPlugins()) {
      if (skipped.has(plugin.id)) continue;
      this.use(plugin);
    }
  }

  get store(): Store {
    if (this.storeService === undefined)
      throw new MissingServiceError(
        "store",
        "没有存储：先装 SqliteStorePlugin 或 MemoryStorePlugin",
      );
    return this.storeService;
  }

  set store(store: Store | undefined) {
    this.storeService = store;
  }

  get blobs(): Blobs {
    if (this.blobsService === undefined)
      throw new MissingServiceError(
        "blobs",
        "没有块存储：先装 FileBlobsPlugin 或 MemoryBlobsPlugin",
      );
    return this.blobsService;
  }

  set blobs(blobs: Blobs | undefined) {
    this.blobsService = blobs;
  }

  get settings(): Settings {
    if (this.settingsService === undefined)
      throw new MissingServiceError("settings", "没有设置：先装 SettingsPlugin");
    return this.settingsService;
  }

  set settings(settings: Settings | undefined) {
    this.settingsService = settings;
  }

  get config(): Config {
    if (this.configService === undefined)
      throw new MissingServiceError("config", "没有配置：先装 ConfigPlugin");
    return this.configService;
  }

  set config(config: Config | undefined) {
    this.configService = config;
  }

  get definitions(): Definitions {
    if (this.definitionsService === undefined)
      throw new MissingServiceError("definitions", "没有定义：先装 DefinitionsPlugin");
    return this.definitionsService;
  }

  set definitions(definitions: Definitions | undefined) {
    this.definitionsService = definitions;
  }

  get assets(): Assets {
    if (this.assetsService === undefined)
      throw new MissingServiceError("assets", "没有素材：先装 AssetPlugin");
    return this.assetsService;
  }

  set assets(assets: Assets | undefined) {
    this.assetsService = assets;
  }

  get images(): Images | undefined {
    if (this.imagesService === undefined || this.configService === undefined) return undefined;
    return this.configService.imageModels.length > 0 ? this.imagesService : undefined;
  }

  set images(images: Images | undefined) {
    this.imagesService = images;
  }

  get forms(): Forms {
    if (this.formsService === undefined)
      throw new MissingServiceError("forms", "没有表单：先装 FormPlugin");
    return this.formsService;
  }

  set forms(forms: Forms | undefined) {
    this.formsService = forms;
  }

  get models(): Models {
    if (this.modelsService === undefined)
      throw new MissingServiceError("models", "没有模型：先装 ModelsPlugin");
    return this.modelsService;
  }

  set models(models: Models | undefined) {
    this.modelsService = models;
  }

  get notices(): Notices {
    if (this.noticesService === undefined)
      throw new MissingServiceError("notices", "没有通知：先装 NoticePlugin");
    return this.noticesService;
  }

  set notices(notices: Notices | undefined) {
    this.noticesService = notices;
  }

  get sessions(): Sessions {
    if (this.sessionsService === undefined)
      throw new MissingServiceError("sessions", "没有会话：先装 SessionPlugin");
    return this.sessionsService;
  }

  set sessions(sessions: Sessions | undefined) {
    this.sessionsService = sessions;
  }

  get workspaces(): Workspaces {
    if (this.workspacesService === undefined)
      throw new MissingServiceError("workspaces", "没有工作区：先装 WorkspacePlugin");
    return this.workspacesService;
  }

  set workspaces(workspaces: Workspaces | undefined) {
    this.workspacesService = workspaces;
  }

  use(plugin: Plugin): void {
    if (this.started) {
      throw new Error(
        `无法登记插件「${plugin.id}」：app.start() 之后不能再 app.use，插件必须在 start() 之前登记`,
      );
    }
    if (this.registeredPlugins.has(plugin.id)) throw new Error(`插件 id 重复：${plugin.id}`);
    this.registeredPlugins.set(plugin.id, plugin);
  }

  async install(plugin: Plugin): Promise<void> {
    if (this.installedPlugins.has(plugin.id)) throw new Error(`插件 id 重复：${plugin.id}`);

    const scope = new RegistrationScope();
    this.scope = scope;

    const fields = this as unknown as Record<string, unknown>;
    const before = { ...fields };
    // 装到一半抛了：路由表也要截回去。
    const routes = this.routes.length;
    try {
      this.record(() => {
        this.routes.length = routes;
      });
      await plugin.install(this);
    } catch (cause) {
      scope.rollback();
      for (const key of Object.keys(fields)) {
        if (!(key in before)) delete fields[key];
      }
      Object.assign(fields, before);
      throw cause;
    } finally {
      this.scope = undefined;
    }
    const changed = [...new Set([...Object.keys(before), ...Object.keys(fields)])].filter(
      (key) => !(key in before) || !(key in fields) || before[key] !== fields[key],
    );
    this.installedPlugins.set(plugin.id, {
      plugin,
      undo: () => {
        scope.rollback();
        for (const key of changed) {
          if (key in before) fields[key] = before[key];
          else delete fields[key];
        }
      },
    });
  }

  installed(): string[] {
    return [...this.installedPlugins.keys()];
  }

  async unuse(id: string): Promise<void> {
    const one = this.installedPlugins.get(id);
    if (one === undefined) {
      if (this.registeredPlugins.delete(id)) return;
      throw new Error(`没有装过插件「${id}」`);
    }
    const dependents = [...this.installedPlugins.values()]
      .filter((other) => other.plugin.requires?.includes(id) === true)
      .map((other) => `「${other.plugin.id}」`);
    if (dependents.length > 0) {
      throw new HostError("plugin-in-use", `不能卸载插件「${id}」：${dependents.join("、")}依赖它`);
    }
    try {
      await one.plugin.uninstall?.(this);
    } catch (cause) {
      throw new HostError(
        "plugin-uninstall-failed",
        `插件「${id}」的 uninstall 抛错：${describe(cause)}`,
        { entity: "plugin", pluginId: id },
      );
    }
    one.undo();
    this.installedPlugins.delete(id);
    this.registeredPlugins.delete(id);
  }

  async unuseAll(ids: readonly string[]): Promise<void> {
    const wanted = new Set(ids);
    for (const id of [...this.installedPlugins.keys()].reverse()) {
      if (wanted.has(id)) await this.unuse(id);
    }
  }

  private pluginOrder(): Plugin[] {
    const order: Plugin[] = [];
    const done = new Set<string>();
    const visiting: string[] = [];
    const visit = (plugin: Plugin): void => {
      if (done.has(plugin.id)) return;
      const at = visiting.indexOf(plugin.id);
      if (at >= 0) {
        throw new Error(
          `无法安装插件「${plugin.id}」：插件依赖成环：${[...visiting.slice(at), plugin.id].join(" → ")}`,
        );
      }
      visiting.push(plugin.id);
      for (const need of plugin.requires ?? []) {
        const dependency = this.registeredPlugins.get(need);
        if (dependency === undefined) {
          throw new Error(
            `无法安装插件「${plugin.id}」：它依赖的插件「${need}」没有登记（先用 app.use 登记它）`,
          );
        }
        visit(dependency);
      }
      visiting.pop();
      done.add(plugin.id);
      order.push(plugin);
    };
    for (const plugin of this.registeredPlugins.values()) visit(plugin);
    return order;
  }

  record(undo: Undo): void {
    this.scope?.record(undo);
  }

  async start(): Promise<void> {
    this.started = true;
    // 插件 install 里就起服务（trpc 会立刻写 host.json）：数据根得先铺好，发现文件不能先于目录出现。
    this.appLock ??= takeAppLock(this.paths, this.log, this.translator.t);
    const bootstrap = await bootstrapDataRoot(this.paths, this.seed, {
      clock: this.clock,
      log: this.log,
      t: this.translator.t,
    });

    await this.installRegistered();

    // 通知是插件（NoticePlugin）：两条启动通知都要等插件装好之后再推，bootstrap 的结果先留着。
    if (this.hasService("notices")) {
      if (bootstrap.archived.length > 0) {
        this.notices.push(configRecoveredNotice(bootstrap.archived, this.translator.t));
      }
      if (this.hasService("store")) {
        const archivedDatabase = this.store.archivedDatabase;
        if (archivedDatabase !== undefined) {
          this.notices.push(databaseArchivedNotice(archivedDatabase, this.translator.t));
        }
      }
    }

    await this.plugins.start();
  }

  /**
   * 按登记顺序装。某一颗要的服务还没挂上来（换存储时 `MemoryStorePlugin` 登记在预装插件之后，
   * 而 `ConfigPlugin` 一装就要读存储）就先搁着，每当又装上一颗就把它再试一遍；
   * 队列走完还是缺服务才把那条报错抛出来。
   */
  private async installRegistered(): Promise<void> {
    const queue = this.pluginOrder().filter((plugin) => !this.installedPlugins.has(plugin.id));
    const waiting: { plugin: Plugin; cause: MissingServiceError }[] = [];
    let at = 0;
    while (at < queue.length || waiting.length > 0) {
      const next = at < queue.length ? queue[at++] : undefined;
      if (next !== undefined) {
        try {
          await this.install(next);
        } catch (cause) {
          if (!(cause instanceof MissingServiceError)) throw cause;
          waiting.push({ plugin: next, cause });
          continue;
        }
      }

      const retry = waiting.splice(0);
      for (const one of retry) {
        try {
          await this.install(one.plugin);
        } catch (cause) {
          if (!(cause instanceof MissingServiceError)) throw cause;
          waiting.push({ plugin: one.plugin, cause });
        }
      }
      if (next === undefined && waiting.length === retry.length) throw waiting[0].cause;
    }
  }

  async stop(): Promise<void> {
    const inflight = this.stopping;
    if (inflight !== undefined) return inflight;

    const stopping = this.settle();
    this.stopping = stopping;
    return stopping;
  }

  private async closePlugins(): Promise<void> {
    for (const [id, one] of [...this.installedPlugins].reverse()) {
      try {
        await one.plugin.uninstall?.(this);
      } catch (cause) {
        this.log.error(
          this.translator.t("插件「{id}」的 uninstall 失败：{why}", {
            id,
            why: describe(cause),
          }),
        );
      }
    }
  }

  private async settle(): Promise<void> {
    try {
      // 会话是插件：`without` 掉之后这里没有它。
      await this.sessionsService?.closeAll();
      await this.closePlugins();
    } finally {
      this.appLock?.release();
      this.appLock = undefined;
    }
  }

  hasService(name: ServiceName): boolean {
    switch (name) {
      case "store":
        return this.storeService !== undefined;
      case "blobs":
        return this.blobsService !== undefined;
      case "assets":
        return this.assetsService !== undefined;
      case "settings":
        return this.settingsService !== undefined;
      case "config":
        return this.configService !== undefined;
      case "definitions":
        return this.definitionsService !== undefined;
      case "forms":
        return this.formsService !== undefined;
      case "models":
        return this.modelsService !== undefined;
      case "notices":
        return this.noticesService !== undefined;
      case "sessions":
        return this.sessionsService !== undefined;
      case "workspaces":
        return this.workspacesService !== undefined;
      default:
        return this[name] !== undefined;
    }
  }

  has(name: DomainName): boolean {
    const domains: Readonly<Record<DomainName, boolean>> = {
      assets: this.hasService("assets"),
      images: this.images !== undefined,
      sessions: this.hasService("sessions"),
      tasks: this.tasks !== undefined,
    };
    return domains[name];
  }

  pipeline<K extends StageName>(stage: K, middleware: Middleware<K>): void {
    this.pipelines.use(stage, middleware);
  }

  on(name: AppEventName, handler: EventHandler): void {
    this.events.on(name, handler);
  }
}
