import { CORE_VERSION } from "@ai-zen/agents-core";

import { bootstrapDataRoot, configRecoveredNotice } from "./bootstrap.js";
import { databaseArchivedNotice } from "../store/archived.js";
import { Sources, type DomainName } from "../plugins/workspace/Sources.js";
import { takeAppLock, type AppLock } from "./AppLock.js";
import { Pipelines, type Middleware, type StageName } from "./Pipelines.js";
import { describe } from "./document.js";
import { HostError } from "./errors.js";
import { Events, type AppEventName, type EventHandler } from "./events.js";
import type { Plugin } from "./Plugin.js";
import { Rows } from "./Rows.js";
import { RegistrationScope, type Undo } from "./scope.js";
import type { FactoryDocuments } from "./seed.js";
import type { HostRoutes } from "../plugins/trpc/t.js";
import { factoryDocuments } from "../factory/index.js";
import { Translations } from "./translator/Translations.js";
import { SDK_VERSION } from "./version.js";
import { SERVICE_NAMES, type ServiceMap, type ServiceName } from "./services.js";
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
import { builtinPlugins } from "../presets.js";

export { SERVICE_NAMES } from "./services.js";
export type { ServiceMap, ServiceName } from "./services.js";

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

  readonly modelsFile: string;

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

type ServiceFields = { [K in ServiceName]?: ServiceMap[K] };

export interface AppCore extends ServiceFields {}

const INTERNAL_FIELDS: ReadonlySet<string> = new Set([
  "paths",
  "clock",
  "ids",
  "log",
  "fetch",
  "versions",
  "launcher",
  "seed",
  "translator",
  "events",
  "pipelines",
  "routes",
  "sources",
  "rows",
  "registeredPlugins",
  "installedPlugins",
  "started",
  "scopes",
  "stopping",
  "appLock",
]);

export class AppCore {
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

  get serviceNames(): string[] {
    return SERVICE_NAMES.filter((name) => this.hasService(name));
  }

  private readonly registeredPlugins = new Map<string, Plugin>();

  private readonly installedPlugins = new Map<string, InstalledPlugin>();

  private started = false;

  private readonly scopes: RegistrationScope[] = [];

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

    this.translator = new Translations(this as unknown as App);

    const skipped = new Set(deps.without ?? []);
    for (const plugin of builtinPlugins()) {
      if (skipped.has(plugin.id)) continue;
      this.use(plugin);
    }
  }

  use(plugin: Plugin): void {
    if (this.started) {
      throw new Error(`app.use(${plugin.id}): plugins must be registered before start()`);
    }
    if (this.registeredPlugins.has(plugin.id)) {
      throw new Error(`duplicate plugin id: ${plugin.id}`);
    }
    this.registeredPlugins.set(plugin.id, plugin);
  }

  async install(plugin: Plugin): Promise<void> {
    if (this.installedPlugins.has(plugin.id)) throw new Error(`duplicate plugin id: ${plugin.id}`);
    if (!this.needsReady(plugin)) throw this.unmetNeedsError(plugin);

    const scope = new RegistrationScope();
    this.scopes.push(scope);

    const before = this.pluginFields();
    // 装到一半抛了：路由表也要截回去。
    const routes = this.routes.length;
    const known = new Set(this.installedPlugins.keys());
    try {
      this.record(() => {
        this.routes.length = routes;
      });
      await plugin.install(this as unknown as App);
    } catch (cause) {
      for (const id of [...this.installedPlugins.keys()].reverse()) {
        if (known.has(id)) continue;
        await this.unuse(id).catch((unuseCause: unknown) => {
          this.log.warn(
            this.translator.t(
              'After plugin "{id}" failed to install, rolling back also failed to uninstall an inner plugin: {why}',
              {
                id,
                why: describe(unuseCause),
              },
            ),
          );
        });
      }
      try {
        await plugin.uninstall?.(this as unknown as App);
      } catch (uninstallCause) {
        this.log.warn(
          this.translator.t(
            'After plugin "{id}" failed to install, its uninstall also failed: {why}',
            {
              id: plugin.id,
              why: describe(uninstallCause),
            },
          ),
        );
      }
      scope.rollback();
      this.restoreFields(before);
      throw cause;
    } finally {
      this.scopes.pop();
    }
    const changed = this.changedFields(before);
    this.installedPlugins.set(plugin.id, {
      plugin,
      undo: () => {
        scope.rollback();
        const fields = this as unknown as Record<string, unknown>;
        for (const key of changed) {
          if (key in before) fields[key] = before[key];
          else delete fields[key];
        }
      },
    });
  }

  private pluginFields(): Record<string, unknown> {
    const fields = this as unknown as Record<string, unknown>;
    const snapshot: Record<string, unknown> = {};
    for (const key of Object.keys(fields)) {
      if (!INTERNAL_FIELDS.has(key)) snapshot[key] = fields[key];
    }
    return snapshot;
  }

  private changedFields(before: Record<string, unknown>): string[] {
    const fields = this as unknown as Record<string, unknown>;
    const keys = new Set([
      ...Object.keys(before),
      ...Object.keys(fields).filter((key) => !INTERNAL_FIELDS.has(key)),
    ]);
    return [...keys].filter(
      (key) => !(key in before) || !(key in fields) || before[key] !== fields[key],
    );
  }

  private restoreFields(before: Record<string, unknown>): void {
    const fields = this as unknown as Record<string, unknown>;
    for (const key of Object.keys(fields)) {
      if (!INTERNAL_FIELDS.has(key) && !(key in before)) delete fields[key];
    }
    for (const [key, value] of Object.entries(before)) fields[key] = value;
  }

  installed(): string[] {
    return [...this.installedPlugins.keys()];
  }

  async unuse(id: string): Promise<void> {
    const one = this.installedPlugins.get(id);
    if (one === undefined) {
      if (this.registeredPlugins.delete(id)) return;
      throw new Error(`app.unuse(${id}): no such installed plugin`);
    }
    const dependents = [...this.installedPlugins.values()]
      .filter((other) => other.plugin.requires?.includes(id) === true)
      .map((other) => this.translator.t('"{id}"', { id: other.plugin.id }));
    if (dependents.length > 0) {
      throw new HostError(
        "plugin-in-use",
        this.translator.t('Cannot uninstall plugin "{id}": {dependents} depends on it', {
          id,
          dependents: dependents.join(this.translator.t(", ")),
        }),
      );
    }
    try {
      await one.plugin.uninstall?.(this as unknown as App);
    } catch (cause) {
      throw new HostError(
        "plugin-uninstall-failed",
        this.translator.t('The uninstall of plugin "{id}" threw: {why}', {
          id,
          why: describe(cause),
        }),
        { entity: "plugin", plugin_id: id },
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
          `cannot install plugin ${plugin.id}: dependency cycle: ${[...visiting.slice(at), plugin.id].join(" -> ")}`,
        );
      }
      visiting.push(plugin.id);
      for (const need of plugin.requires ?? []) {
        const dependency = this.registeredPlugins.get(need);
        if (dependency === undefined) {
          throw new Error(
            `cannot install plugin ${plugin.id}: required plugin ${need} is not registered (call app.use first)`,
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
    this.scopes.at(-1)?.record(undo);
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
        await this.notices?.push(configRecoveredNotice(bootstrap.archived, this.translator.t));
      }
      if (this.hasService("store")) {
        const archivedDatabase = this.store?.archivedDatabase;
        if (archivedDatabase !== undefined) {
          await this.notices?.push(databaseArchivedNotice(archivedDatabase, this.translator.t));
        }
      }
    }
  }

  /**
   * 按登记顺序装。某一颗要的服务还没挂上来（例如换存储时 `MemoryStorePlugin` 登记在预装插件之后，
   * 而某颗插件一装就要读存储）就先搁着，每当又装上一颗就把它再试一遍；
   * 队列走完还是缺服务才把那条报错抛出来。
   */
  private async installRegistered(): Promise<void> {
    const queue = this.pluginOrder().filter((plugin) => !this.installedPlugins.has(plugin.id));
    const waiting: Plugin[] = [];
    let at = 0;
    while (at < queue.length || waiting.length > 0) {
      const next = at < queue.length ? queue[at++] : undefined;
      if (next !== undefined) {
        if (!this.needsReady(next)) {
          waiting.push(next);
          continue;
        }
        await this.install(next);
      }

      const progressed = await this.drainWaiting(waiting);
      if (next === undefined && !progressed) {
        const stuck = waiting[0];
        if (stuck === undefined) return;
        throw this.unmetNeedsError(stuck);
      }
    }
  }

  private async drainWaiting(waiting: Plugin[]): Promise<boolean> {
    const retry = waiting.splice(0);
    let installed = 0;
    for (const one of retry) {
      if (!this.needsReady(one)) {
        waiting.push(one);
        continue;
      }
      await this.install(one);
      installed += 1;
    }
    return installed > 0;
  }

  private needsReady(plugin: Plugin): boolean {
    return (plugin.needs ?? []).every((name) => this.hasService(name));
  }

  private unmetNeedsOf(plugin: Plugin): ServiceName[] {
    return (plugin.needs ?? []).filter((name) => !this.hasService(name));
  }

  private unmetNeedsError(plugin: Plugin): Error {
    return new Error(
      `cannot install plugin ${plugin.id}: required services not installed: ${this.unmetNeedsOf(plugin).join(", ")}`,
    );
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
      // 前一颗的 uninstall 可能已经把后面那些插件卸掉了（`UserPluginsPlugin` 会卸用户插件）；
      // 先把自己的登记摘掉，免得自己的 uninstall 里又被别人卸一遍。
      if (this.installedPlugins.get(id) !== one) continue;
      this.installedPlugins.delete(id);
      try {
        await one.plugin.uninstall?.(this as unknown as App);
      } catch (cause) {
        this.log.error(
          this.translator.t('The uninstall of plugin "{id}" failed: {why}', {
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
      await this.sessions?.closeAll();
      await this.closePlugins();
    } finally {
      this.appLock?.release();
      this.appLock = undefined;
    }
  }

  hasService(name: ServiceName): boolean {
    return (this as unknown as Record<string, unknown>)[name] !== undefined;
  }

  has(name: DomainName): boolean {
    return this.hasService(name);
  }

  pipeline<K extends StageName>(stage: K, middleware: Middleware<K>): void {
    this.pipelines.use(stage, middleware);
  }

  on(name: AppEventName, handler: EventHandler): void {
    this.events.on(name, handler);
  }
}

export type App = AppCore & ServiceMap;

export const App: new (deps: AppDeps) => App = AppCore as unknown as new (deps: AppDeps) => App;
