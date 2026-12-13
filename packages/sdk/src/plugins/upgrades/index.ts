/**
 * 升级这一模块的插件入口（`TRD.md` §6.1 / §9）。
 *
 * 模块表上这一格写的是：`upgrades` 提供 `app.upgrades`、路由组 `host.upgrade`、自带「版本 pin、registry
 * 询问、退出码」。所以这一颗装的是两样，两个口各一样：
 *
 * - `app.provide("upgrades", …)`：根上那份服务（读作 `app.upgrades`，`./Upgrades.ts`）。验「这一版拿得到」、
 *   写 pin、清 pin 都在它身上；握手那一格（`host.initialize` 的 `modules`）报的就是这个名字；
 * - `app.routes.register(upgradesProcedures, upgradesHandlers(service))`：`host.upgrade` 进**模块表**
 *  （§10：它不在核心表里）。不装这一颗，这条名字与 `app.upgrades` 就真的不存在。
 *
 * **它是工厂、不是现成的常量**，与别的那几颗不同：它要宿主交一样东西 —— 退出能力。模块只说「请以这个码
 * （75）退」，`process.exit` 只有宿主做得到（`packages/sdk/src/host/cli.ts` 的 `serve` 那一处把
 * `HostLifecycle.requestUpgradeExit` 接进来）。所以这里收一格 `requestExit`，其余几格（pin 落在哪儿、
 * 这一版是哪个号、registry 怎么问、日志往哪儿写）由这一颗自己从根上取或就地定：
 *
 * - pin 的位置从数据根算（`host/paths.ts` 的 `pathsFor` 是唯一出处）；
 * - 版本号取 `app.versions.host`（构建期烘进来的常量，见 `host/version.ts`）；
 * - registry 询问与那一句失败日志是这一模块自带的（§9：「自带 registry 询问」），写 stderr ——
 *   这一颗出来说话的场合全是宿主的启动/升级那一侧，宿主自己那几行也写在那里（`cli.ts` 的 `writeStderr`）。
 *
 * `requires` 不写：它不依赖别的模块。`app.upgrades` 与 `host.upgrade` 两样一起出现、一起消失 —— 装不上
 * 它，宿主就没有升级这条路（`host.upgrade` 不在核心表里，谁也替不了它）。
 *
 * 收尾不在 `install` 里：服务上有 `start()` / `close()`，`App.start()` 与 `App.stop()` 的最后一步
 * （`Modules.start` / `Modules.close`）会等它们跑完 —— 核心不认识 `upgrades` 这个名字（§9 末句）。
 *
 * 次序：服务先造好，`provide` 与那条过程的实现用的是**同一个对象**。两处各造一份就是两本账（pin 上写了
 * 什么与「这一趟为什么退」对不上）。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { pathsFor } from "../../host/paths.js";
import { Upgrades, registryHasVersion } from "./Upgrades.js";
import { upgradesHandlers, upgradesProcedures } from "./procedures.js";

export { HOST_PACKAGE, UPGRADE_EXIT_CODE, Upgrades, registryHasVersion } from "./Upgrades.js";
export { upgradesHandlers, upgradesProcedures } from "./procedures.js";

export interface UpgradesOptions {
  /** 写好了 pin 之后请求宿主以升级为由退出（75）；宿主自己决定怎么退 */
  readonly requestExit: (code: number) => void;
}

/** 出网失败那一句（`Upgrades` 的 `log` 那一格）往哪儿写：与宿主自己那几行同一个口径 */
function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

export function upgrades(options: UpgradesOptions): Plugin {
  return {
    id: "upgrades",
    install(app: App): void {
      const service = new Upgrades({
        versionPinFile: pathsFor(app.paths.dataRoot).versionPinFile,
        installedVersion: () => app.versions.host,
        requestExit: options.requestExit,
        registryHas: (version) => registryHasVersion(version, writeStderr),
        log: writeStderr,
      });
      // 挂模块：读作 `app.upgrades`。交回的就是上面那一个对象（`provide` 只把它记进模块表并挂到根上）
      app.provide("upgrades", () => service);
      // 表与实现一起登记：`listen` 那一处会把实现并进核心实现表（`server/trpc.ts`），重名在装配期抛
      app.routes.register(upgradesProcedures, upgradesHandlers(service));
    },
  };
}
