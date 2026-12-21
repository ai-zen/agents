import { CORE_VERSION } from "@ai-zen/agents-core";

import { Assets } from "../modules/asset/Assets.js";
import { Images } from "../modules/asset/Images.js";
import { bootstrapDataRoot, configRecoveredNotice } from "../modules/config/bootstrap.js";
import { Credentials } from "../modules/credential/Credentials.js";
import { Translations } from "../modules/translator/Translations.js";
import { Notices } from "../modules/notice/Notices.js";
import { Search } from "../modules/search/Search.js";
import { Sessions } from "../modules/session/Sessions.js";
import { databaseArchivedNotice } from "../store/archived.js";
import type { Blobs, Store } from "../store/Store.js";
import { Sources, type DomainName } from "../modules/workspace/Sources.js";
import { takeAppLock, type AppLock } from "./AppLock.js";
import { Workspaces } from "../modules/workspace/Workspaces.js";
import { Pipelines, type Middleware, type StageName } from "./Pipelines.js";
import { describe } from "./document.js";
import { HostError } from "./errors.js";
import { Events, type AppEventName, type EventHandler } from "./events.js";
import { Forms } from "../modules/form/registry.js";
import type { Plugin } from "./Plugin.js";
import { Plugins } from "../plugin/Plugins.js";
import { Rows } from "./Rows.js";
import { RegistrationScope, type Undo } from "./scope.js";
import type { FactoryDocuments } from "./seed.js";
import type { Config } from "../modules/config/Config.js";
import type { Definitions } from "../modules/definition/Definitions.js";
import type { Settings } from "../modules/settings/Settings.js";
import { Models } from "../modules/models/Models.js";
import type { AcpServe } from "../plugins/acp/AcpServe.js";
import type { AsyncTasks } from "../plugins/async-tasks/AsyncTasks.js";
import type { Guard } from "../plugins/guard/Guard.js";
import type { Handoff } from "../plugins/handoff/Handoff.js";
import type { Mcp } from "../plugins/mcp/Mcp.js";
import type { TrpcServe } from "../plugins/trpc/TrpcServe.js";
import type { Upgrades } from "../plugins/upgrades/Upgrades.js";
import type { HostRoutes } from "../plugins/trpc/t.js";
import { factoryDocuments } from "../factory/index.js";
import { SDK_VERSION } from "./version.js";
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

const SERVICE_NAMES = ["handoff", "guard", "mcp", "upgrades", "acp", "trpc", "tasks"] as const;

export type ServiceName = "acp" | "guard" | "handoff" | "mcp" | "upgrades";

export function serviceOf<K extends ServiceName>(
  app: Pick<App, K | "translator">,
  name: K,
): NonNullable<App[K]> {
  const service = app[name];
  if (service === undefined) {
    throw new HostError(
      `${name}-missing`,
      app.translator.t("根上没有 app.{name}：该服务未安装，无法获取它", { name }),
    );
  }
  return service as NonNullable<App[K]>;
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
}

export class App {
  private storeService: Store | undefined;

  private blobsService: Blobs | undefined;

  private settingsService: Settings | undefined;

  private configService: Config | undefined;

  private definitionsService: Definitions | undefined;

  readonly paths: Paths;

  readonly clock: Clock;

  readonly ids: Ids;

  readonly log: Log;

  readonly fetch: Fetch;

  readonly versions: Versions;

  readonly launcher: boolean;

  readonly seed: FactoryDocuments;

  readonly translator: Translations;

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

  readonly routes: HostRoutes[] = [];

  readonly sources = new Sources((undo) => this.record(undo));

  readonly rows = new Rows((undo) => this.record(undo));

  readonly models: Models;

  readonly plugins: Plugins;

  handoff?: Handoff;
  guard?: Guard;
  mcp?: Mcp;
  upgrades?: Upgrades;
  acp?: AcpServe;
  trpc?: TrpcServe;
  tasks?: AsyncTasks;

  get serviceNames(): string[] {
    return SERVICE_NAMES.filter((name) => this[name] !== undefined);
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

    this.imageModels = new Images(this);

    this.assets = new Assets(this);

    this.credentials = new Credentials(this);

    this.search = new Search(this);

    this.sessions = new Sessions(this);
    this.workspaces = new Workspaces(this);

    this.notices = new Notices(this);

    this.forms = new Forms(this);

    this.models = new Models(this);

    this.plugins = new Plugins(this);
  }

  get store(): Store {
    if (this.storeService === undefined)
      throw new Error("没有存储：先装 SqliteStorePlugin 或 MemoryStorePlugin");
    return this.storeService;
  }

  set store(store: Store | undefined) {
    this.storeService = store;
  }

  get blobs(): Blobs {
    if (this.blobsService === undefined)
      throw new Error("没有块存储：先装 FileBlobsPlugin 或 MemoryBlobsPlugin");
    return this.blobsService;
  }

  set blobs(blobs: Blobs | undefined) {
    this.blobsService = blobs;
  }

  get settings(): Settings {
    if (this.settingsService === undefined) throw new Error("没有设置：先装 SettingsPlugin");
    return this.settingsService;
  }

  set settings(settings: Settings | undefined) {
    this.settingsService = settings;
  }

  get config(): Config {
    if (this.configService === undefined) throw new Error("没有配置：先装 ConfigPlugin");
    return this.configService;
  }

  set config(config: Config | undefined) {
    this.configService = config;
  }

  get definitions(): Definitions {
    if (this.definitionsService === undefined) throw new Error("没有定义：先装 DefinitionsPlugin");
    return this.definitionsService;
  }

  set definitions(definitions: Definitions | undefined) {
    this.definitionsService = definitions;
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
    if (bootstrap.archived.length > 0) {
      this.notices.push(configRecoveredNotice(bootstrap.archived, this.translator.t));
    }

    for (const plugin of this.pluginOrder()) {
      if (!this.installedPlugins.has(plugin.id)) await this.install(plugin);
    }
    const archivedDatabase = this.store.archivedDatabase;
    if (archivedDatabase !== undefined) {
      this.notices.push(databaseArchivedNotice(archivedDatabase, this.translator.t));
    }

    await this.plugins.start();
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
      await this.sessions.closeAll();
      await this.closePlugins();
    } finally {
      this.appLock?.release();
      this.appLock = undefined;
    }
  }

  has(name: DomainName): boolean {
    const domains: Readonly<Record<DomainName, boolean>> = {
      assets: true,
      images: this.images !== undefined,
      sessions: true,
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
