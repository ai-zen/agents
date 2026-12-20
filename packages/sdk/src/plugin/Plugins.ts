import type { App } from "../app/App.js";
import { describe } from "../app/document.js";
import { createTranslator } from "../modules/translator/index.js";
import { HostError } from "../link/hostError.js";
import { discoverPlugins, type PluginCandidate } from "./discover.js";
import { loadPlugin, type LoadedPlugin } from "./load.js";
import {
  installProblemText,
  stateProblemText,
  type InstallProblem,
  type StateProblem,
} from "./reason.js";
import { readPluginState, writePluginState } from "./state.js";

export interface PluginRow {

  readonly id: string;

  readonly origin: "factory" | "user";

  readonly enabled: boolean;

  readonly state: "installed" | "disabled" | "failed";

  readonly reason?: string;
}

export interface PluginsListing {
  readonly plugins: PluginRow[];

  readonly stateError?: string;
}

interface UserRow {
  readonly id: string;
  readonly state: "installed" | "disabled" | "failed";

  readonly problem?: InstallProblem;
}

export class Plugins {

  private factory: readonly string[] = [];
  private user: readonly UserRow[] = [];

  private disabled: readonly string[] = [];

  private broken: StateProblem | undefined;

  constructor(
    private readonly app: Pick<App, "paths" | "log" | "install" | "installed" | "translator">,
  ) {}

  async start(): Promise<void> {

    this.factory = this.app.installed();

    const reading = await readPluginState(this.app.paths.pluginsFile);
    if (reading.ok) {
      this.disabled = reading.disabled;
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

    const english = createTranslator(() => "en", this.app.log);
    if (this.broken !== undefined) {
      this.app.log.error(`No user plugin was installed: ${stateProblemText(this.broken, english)}`);
    }
    for (const row of this.user) {
      if (row.problem === undefined) continue;
      this.app.log.warn(installProblemText(row.id, row.problem, english));
    }
  }

  listing(): PluginsListing {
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

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    if (this.factory.includes(id)) {
      throw new HostError(
        "invalid-params",
        "plugin-not-toggleable",
        `「${id}」是出厂插件，不能停用：出厂那几颗是这一台的产品决定`,
        { entity: "plugin", pluginId: id },
      );
    }
    if (!this.user.some((row) => row.id === id)) {
      throw new HostError("not-found", "plugin-missing", `这一层没有 id 为「${id}」的用户插件`, {
        entity: "plugin",
        pluginId: id,
      });
    }
    if (this.broken !== undefined) {

      throw new HostError(
        "invalid-params",
        "config-unreadable",
        `这一次一个字都没写：${stateProblemText(this.broken, this.app.translator.t)}`,
      );
    }

    const wasDisabled = this.disabled.includes(id);
    if (wasDisabled === !enabled) return;
    const next = enabled ? this.disabled.filter((one) => one !== id) : [...this.disabled, id];
    await writePluginState(this.app.paths.pluginsFile, next);
    this.disabled = next;
  }

  private wishOf(id: string): boolean {
    return this.broken === undefined && !this.disabled.includes(id);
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
          this.app.install(plugin);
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
