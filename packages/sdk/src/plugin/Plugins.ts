/**
 * 用户插件那一域：这一台发现到了哪几颗、本次启动装上了哪几颗、谁被停用了（`TRD.md` §6.6）。
 *
 * 三条口径就是这一份的全部形状：
 *
 * 1. **发现只有一层**（`paths.pluginsDir`）：一个子目录一颗插件。这一份不去别处找，`workspace.reload`
 *    那一趟也不重扫 —— 装 / 不装只发生在 `App.start()` 那一趟。
 * 2. **停用＝不 `install`**：它不 `provide` 模块、不登记过程、不挂中间件、不订阅、不认领行格、不登记
 *    设置、不登记来源 —— 与这台宿主没装这一颗是同一句话。停用不是删除：目录与它写在 `settings.json`
 *    里的值都在（那些键在停用期间按未知键被点名一次，`TRD.md` §18.3 的既有行为）。
 * 3. **一颗坏的只让它自己不装**：其余插件与出厂照跑，宿主照常起来；坏的那一颗点名（日志一行 +
 *    `rows()` 里那一行的 `reason`），装到一半的登记由 `App.install` 的回滚作用域撤掉。出厂插件装失败
 *    仍按原样上抛，不走这里。
 *
 * 信任边界（照实写，不做假边界）：插件与宿主**同一个进程**，拿得到整个根（`App` 与它上面的一切、
 * `node:fs`、`node:child_process`、网络），以宿主那个系统用户的身份跑。一个数据根一台宿主，一颗用户
 * 插件能影响这一台上的每一段会话与每一个连上的客户端。没有沙箱、没有按插件的权限、没有远程安装 ——
 * **能往 `pluginsDir` 写目录的人就是装了一颗插件**。这里不做「只给几格」的受限 `app` 外观：同进程的
 * JS 只要还能 `import("node:fs")`，少给几格就只是把边界写成了假象。
 *
 * 这里会出什么错：把「这一趟没装」记成「这一颗不存在」（于是停用的那一颗在 `rows()` 里查不到，界面
 * 上那个开关就没有了）；或者把一颗坏插件的错往上抛（一整台宿主因为一颗用户写的文件起不来）。
 */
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

/** 线上那一行（`plugins.list` 的出参形状）：这台宿主认识的每一颗插件，说清它的来路与此刻的状态 */
export interface PluginRow {
  /** 目录名（用户插件）或代码里那一颗的 `id`（出厂插件） */
  readonly id: string;
  /** 出厂 / 用户：出厂那几行只读（`enabled` 恒 `true`） */
  readonly origin: "factory" | "user";
  /** **愿望**：`plugins.json` 与出厂固定值的合成，`setEnabled` 之后当场变（重启之后 `state` 才跟） */
  readonly enabled: boolean;
  /** **本次启动的实际结果**：装上了 / 停用没装 / 装失败（带 `reason`） */
  readonly state: "installed" | "disabled" | "failed";
  /** 装失败的那一句成品话：点名哪一颗、错在哪（交给界面的那一刻现渲染，见 `plugin/reason.ts`） */
  readonly reason?: string;
}

/** `plugins.list` 交回的那一份：这一台认识的插件，加上状态表自己那一笔（没坏就没有它） */
export interface PluginsListing {
  readonly plugins: PluginRow[];
  /**
   * `plugins.json` 读不出来时那一句（fail-closed：全部用户插件不装）。
   *
   * 为什么要在顶层单开一格：状态表坏的时候，**目录里可能一颗用户插件都没有** ——
   * 那几行不存在，就没有任何一行能把「状态表坏了」说出来，用户只会看到自己停用过的插件又都回来了。
   */
  readonly stateError?: string;
}

/** 用户插件在内存里那一行：`enabled` 不在里面 —— 它是愿望，每次读的时候按状态表算，改完当场对 */
interface UserRow {
  readonly id: string;
  readonly state: "installed" | "disabled" | "failed";
  /** 这一颗自己坏在哪：只有「这一颗坏了」才有它，状态表坏那一笔在 `broken` 上 */
  readonly problem?: InstallProblem;
}

export class Plugins {
  /** 出厂那几颗的 `id`（`start()` 那一刻已经装上的那些）：它们不可停用，这里是那一层的判据 */
  private factory: readonly string[] = [];
  private user: readonly UserRow[] = [];
  /** 状态表里那几条 `id`（原样保留，不认识的也留着 —— 目录删了不该顺手把那一笔抹掉） */
  private disabled: readonly string[] = [];
  /** 状态表坏在哪：坏了就 fail-closed（全部用户插件不装），写口也拒 */
  private broken: StateProblem | undefined;

  constructor(
    private readonly app: Pick<App, "paths" | "log" | "install" | "installed" | "translator">,
  ) {}

  /**
   * 装用户插件：读状态表 → 扫一层目录 → 取入口 → 按 `requires` 次序同步 `install`。
   *
   * 次序在 `App.start()` 里是 `bootstrapDataRoot()` 之后、`settings.load()` 之前：插件在 `install` 里
   * 登记设置格与行格，第一趟读盘就得看得见它们。
   *
   * 全程不往外抛（`discoverPlugins` 只有「数据根这一层读不了」那一种错会穿出去）：一颗用户写的插件
   * 不该把宿主挡在起来之前。
   */
  async start(): Promise<void> {
    // 出厂那几颗是宿主在 `start()` 之前 `install` 的（`packages/host/src/index.ts` 的清单与装配现场的
    // `upgrades`）。这一趟只装用户插件，所以此刻的账就是出厂那一份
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
      // fail-closed：一份读不出来的状态表不许把用户停用过的插件重新装上。整份只记在 `broken` 上
      // （那一句由 `listing()` 的顶层 `stateError` 说），行上不再重复一遍
      for (const candidate of discovered.candidates) {
        rows.set(candidate.id, { id: candidate.id, state: "failed" });
      }
    } else {
      await this.installAll(discovered.candidates, rows);
    }
    this.user = [...rows.values()].sort((left, right) => byName(left.id, right.id));
    // 点名：一颗没装上的插件只在 `plugins.list` 里看得见是不够的 —— 宿主启动时那一行 stderr 是
    // 没有界面的人（脚本、日志聚合）唯一的去处。日志那一半一律英文（`TRD.md` 附录 A.3）：同一句走
    // 英文字典渲染，不为它再写一份措辞
    const english = createTranslator(() => "en", this.app.log);
    if (this.broken !== undefined) {
      this.app.log.error(`No user plugin was installed: ${stateProblemText(this.broken, english)}`);
    }
    for (const row of this.user) {
      if (row.problem === undefined) continue;
      this.app.log.warn(installProblemText(row.id, row.problem, english));
    }
  }

  /**
   * 交给界面的那一份：`plugins.list` / `plugins.setEnabled` 的出参。
   *
   * 两句成品话（`reason` / `stateError`）都**在这里**现渲染：装插件那一趟是 `settings.load()` 之前，
   * 那时语言还没读出来；而交出去这一列时语言已经读好了（`plugin/reason.ts` 的文件头）。
   */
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

  /**
   * 改一颗用户插件的启停愿望：写进状态表，交回由调用方问 {@link rows}。
   *
   * **重启宿主之后才生效**：这一趟只写愿望，装 / 不装发生在下一次 `start()`。所以写完之后 `enabled`
   * 当场变、`state` 不变 —— 界面据此显示「重启后生效」，不必另开一格。
   *
   * 三种错，各是一句成品话：出厂插件不可停用、这一层没有这一颗、状态表坏着写不进去。
   */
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
      // 与 §18.5 坏 `settings.json` 的写口拒同一处置：坏文件不替它猜结构，一个字节都不写。
      // 这一句是当场抛给这次调用的，语言已经读好了，所以这里直接现渲染
      throw new HostError(
        "invalid-params",
        "config-unreadable",
        `这一次一个字都没写：${stateProblemText(this.broken, this.app.translator.t)}`,
      );
    }
    // 已经在想要的那一档上：这一笔什么都没改，不必把文件重写一遍
    const wasDisabled = this.disabled.includes(id);
    if (wasDisabled === !enabled) return;
    const next = enabled ? this.disabled.filter((one) => one !== id) : [...this.disabled, id];
    await writePluginState(this.app.paths.pluginsFile, next);
    this.disabled = next;
  }

  /** 这一颗的愿望：状态表里写着它就是停用；状态表坏了按 fail-closed 一律不算启用 */
  private wishOf(id: string): boolean {
    return this.broken === undefined && !this.disabled.includes(id);
  }

  /**
   * 把发现到的那几颗装上：停用的记 `disabled`、同 id 撞出厂的不装、入口坏的记 `failed`，
   * 其余的按 `requires` 拓扑装（同层按 `id` 字典序 —— `candidates` 已经是那个次序）。
   */
  private async installAll(
    candidates: readonly PluginCandidate[],
    rows: Map<string, UserRow>,
  ): Promise<void> {
    const pending: LoadedPlugin[] = [];
    for (const candidate of candidates) {
      if (this.factory.includes(candidate.id)) {
        // 出厂赢：出厂那几颗的 id 是 `requires` 指得到的、是产品保证（§9 的模块表）。让用户那一颗
        // 顶上去，同一串 `requires` 在不同机器上就指到了不同的东西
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

    // 装上的账：出厂那几颗先算上（`requires` 指出厂是允许的，出厂永远在）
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
          // `install` 抛了、登记撞名了（模块名、设置键、行格、来源 id、过程名）：`App.install` 已经
          // 把这一颗这一趟登过的撤掉了，这里只记下它是哪一颗、错在哪，接着装下一颗
          rows.set(plugin.id, {
            id: plugin.id,
            state: "failed",
            problem: { key: "install-threw", why: describe(cause) },
          });
        }
      }
      waiting = waiting.filter((plugin) => !ready.includes(plugin));
    }
    // 剩下的：`requires` 里那几颗没装上 —— 这一层没有、它被停用了、它自己也没装上，或者互相等着成环。
    // 环里每一颗都会走到这一行（各自点名它要的那一颗），不只报第一颗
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

/** 字典序：`<` 不随语言环境变，`localeCompare` 会 */
function byName(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
