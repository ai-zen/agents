import { z } from "zod";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import { discoverPlugins, type PluginCandidate } from "./discover.js";
import { loadPlugin, type LoadedPlugin } from "./load.js";
import {
  installProblemText,
  stateProblemText,
  type InstallProblem,
  type StateProblem,
} from "./reason.js";
import { readPluginState, writePluginState } from "./state.js";

export const pluginRowSchema = z.object({
  id: z.string(),
  origin: z.enum(["factory", "user"]),
  enabled: z.boolean(),
  state: z.enum(["installed", "disabled", "failed"]),
  reason: z.string().optional(),
});

export const userPluginsListingSchema = z.object({
  plugins: z.array(pluginRowSchema),

  stateError: z.string().optional(),
});

export type PluginRow = z.infer<typeof pluginRowSchema>;

export type UserPluginsListing = z.infer<typeof userPluginsListingSchema>;

interface UserRow {
  readonly id: string;
  readonly state: "installed" | "disabled" | "failed";

  readonly problem?: InstallProblem;
}

export class UserPlugins {
  private factory: readonly string[] = [];
  private user: readonly UserRow[] = [];

  private disabled: readonly string[] = [];

  private broken: StateProblem | undefined;

  constructor(
    private readonly app: Pick<
      App,
      "paths" | "log" | "install" | "unuse" | "unuseAll" | "installed" | "translator"
    >,
  ) {}

  /**
   * `UserPlugins` 服务起在 `App.install` 写完 `installedPlugins` 之前，自己的 id 由调用方传进来，
   * 一并记进出厂名单。
   */
  async start(self: string): Promise<void> {
    this.factory = [...new Set([...this.app.installed(), self])];
    await this.scan();
  }

  async reload(): Promise<UserPluginsListing> {
    await this.unload();
    await this.scan();
    return this.listing();
  }

  /** 卸掉不在出厂名单里的用户插件（逆序，依赖方先卸）。 */
  async unload(): Promise<void> {
    const user = this.app.installed().filter((id) => !this.factory.includes(id));
    await this.app.unuseAll(user);
  }

  listing(): UserPluginsListing {
    const t = this.app.translator.t;
    return {
      plugins: [
        ...this.factory.map((id) => ({
          id,
          origin: "factory" as const,
          enabled: true,
          state: "installed" as const,
        })),
        ...this.user.map((row) => ({
          id: row.id,
          origin: "user" as const,
          enabled: this.wishOf(row.id),
          state: row.state,
          ...(row.problem === undefined
            ? {}
            : { reason: installProblemText(row.id, row.problem, t) }),
        })),
      ],
      ...(this.broken === undefined ? {} : { stateError: stateProblemText(this.broken, t) }),
    };
  }

  async setEnabled(id: string, enabled: boolean): Promise<PluginRow> {
    if (this.factory.includes(id)) {
      throw new HostError(
        "plugin-not-toggleable",
        this.app.translator.t("无法停用出厂插件「{id}」：出厂插件由产品预置，不能停用", { id }),
        { entity: "plugin", plugin_id: id },
      );
    }
    if (!this.user.some((row) => row.id === id)) {
      throw new HostError(
        "plugin-missing",
        this.app.translator.t("当前层级没有 id 为「{id}」的用户插件", { id }),
        {
          entity: "plugin",
          plugin_id: id,
        },
      );
    }
    if (this.broken !== undefined) {
      throw new HostError(
        "config-unreadable",
        this.app.translator.t("未写入任何内容：{why}", {
          why: stateProblemText(this.broken, this.app.translator.t),
        }),
      );
    }

    const wasDisabled = this.disabled.includes(id);
    if (wasDisabled === !enabled) return this.pluginOf(id);
    const next = enabled ? this.disabled.filter((one) => one !== id) : [...this.disabled, id];
    if (!enabled) {
      if (this.app.installed().includes(id)) await this.app.unuse(id);
      await writePluginState(this.app.paths.pluginsFile, next);
      this.disabled = next;
      this.replaceRow({ id, state: "disabled" });
      return this.pluginOf(id);
    }
    await writePluginState(this.app.paths.pluginsFile, next);
    this.disabled = next;
    await this.enable(id);
    return this.pluginOf(id);
  }

  pluginOf(id: string): PluginRow {
    const plugin = this.listing().plugins.find((row) => row.id === id);
    if (plugin === undefined) throw new Error(`the user plugin list has no plugin "${id}"`);
    return plugin;
  }

  private async enable(id: string): Promise<void> {
    const discovered = await discoverPlugins(this.app.paths.pluginsDir);
    const failure = discovered.failures.find((one) => one.id === id);
    if (failure !== undefined) {
      this.fail(id, failure.problem);
      return;
    }
    const candidate = discovered.candidates.find((one) => one.id === id);
    if (candidate === undefined) {
      this.fail(id, { key: "manifest-missing" });
      return;
    }
    const missing = candidate.requires.filter((need) => !this.app.installed().includes(need));
    if (missing.length > 0) {
      this.fail(id, { key: "requires-missing", needs: missing.join("」「") });
      return;
    }
    const loaded = await loadPlugin(candidate);
    if (!loaded.ok) {
      this.fail(id, loaded.problem);
      return;
    }
    try {
      await this.app.install(loaded.plugin);
    } catch (cause) {
      this.fail(id, { key: "install-threw", why: describe(cause) });
      return;
    }
    this.replaceRow({ id, state: "installed" });
  }

  private fail(id: string, problem: InstallProblem): void {
    this.replaceRow({ id, state: "failed", problem });
    this.app.log.warn(installProblemText(id, problem, this.app.translator.t));
  }

  private replaceRow(next: UserRow): void {
    const at = this.user.findIndex((row) => row.id === next.id);
    this.user =
      at < 0
        ? [...this.user, next].sort((left, right) => byName(left.id, right.id))
        : this.user.map((row, index) => (index === at ? next : row));
  }

  private wishOf(id: string): boolean {
    return this.broken === undefined && !this.disabled.includes(id);
  }

  private async scan(): Promise<void> {
    const reading = await readPluginState(this.app.paths.pluginsFile);
    if (reading.ok) {
      this.disabled = reading.disabled;
      this.broken = undefined;
    } else {
      this.broken = reading.problem;
    }

    const discovered = await discoverPlugins(this.app.paths.pluginsDir);
    const rows = new Map<string, UserRow>();
    for (const failure of discovered.failures) {
      rows.set(failure.id, { id: failure.id, state: "failed", problem: failure.problem });
    }
    if (this.broken !== undefined) {
      for (const candidate of discovered.candidates) {
        rows.set(candidate.id, { id: candidate.id, state: "failed" });
      }
    } else {
      await this.installAll(discovered.candidates, rows);
    }
    this.user = [...rows.values()].sort((left, right) => byName(left.id, right.id));

    const t = this.app.translator.t;
    if (this.broken !== undefined) {
      this.app.log.error(
        t("没有任何用户插件被安装：{why}", { why: stateProblemText(this.broken, t) }),
      );
    }
    for (const row of this.user) {
      if (row.problem === undefined) continue;
      this.app.log.warn(installProblemText(row.id, row.problem, t));
    }
  }

  private async installAll(
    candidates: readonly PluginCandidate[],
    rows: Map<string, UserRow>,
  ): Promise<void> {
    const pending: LoadedPlugin[] = [];
    for (const candidate of candidates) {
      if (this.factory.includes(candidate.id)) {
        rows.set(candidate.id, {
          id: candidate.id,
          state: "failed",
          problem: { key: "id-is-factory" },
        });
        continue;
      }
      if (this.disabled.includes(candidate.id)) {
        rows.set(candidate.id, { id: candidate.id, state: "disabled" });
        continue;
      }
      const loaded = await loadPlugin(candidate);
      if (loaded.ok) pending.push(loaded.plugin);
      else rows.set(candidate.id, { id: candidate.id, state: "failed", problem: loaded.problem });
    }

    const installed = new Set(this.factory);
    let waiting = pending;
    for (;;) {
      const ready = waiting.filter((plugin) =>
        plugin.requires.every((need) => installed.has(need)),
      );
      if (ready.length === 0) break;
      for (const plugin of ready) {
        try {
          await this.app.install(plugin);
          installed.add(plugin.id);
          rows.set(plugin.id, { id: plugin.id, state: "installed" });
        } catch (cause) {
          rows.set(plugin.id, {
            id: plugin.id,
            state: "failed",
            problem: { key: "install-threw", why: describe(cause) },
          });
        }
      }
      waiting = waiting.filter((plugin) => !ready.includes(plugin));
    }

    for (const plugin of waiting) {
      const missing = plugin.requires.filter((need) => !installed.has(need));
      rows.set(plugin.id, {
        id: plugin.id,
        state: "failed",
        problem: { key: "requires-missing", needs: missing.join("」「") },
      });
    }
  }
}

function byName(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
