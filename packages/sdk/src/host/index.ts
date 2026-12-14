/**
 * `@ai-zen/agents-sdk/host` 的入口：宿主进程里那些与「这一份产品是什么」无关的正文。
 *
 * 数据根与它的固定位置、升级 pin、三个版本号、停机（含升级那一路的退出码 75）都在这里。命令行不在这里：
 * 用法串、参数解析、子命令分派、起服务与启动那五行、信号、退出码映射是宿主的（`packages/host/src/cli.ts`），
 * 装配根的现场也是它的（同包 `index.ts`）—— 这一层只交出那两份要用的业务：往哪儿放（`pathsFor` /
 * `resolveDataRoot`）与怎么停（`HostLifecycle` / `lifecycleHandlers`）。
 *
 * 升级那三样（退出码、包名、registry 询问）的正文搬到了 `plugins/upgrades/`（`TRD.md` §9：`upgrades`
 * 那一行自带这三样）；这里只是转手 —— `server-client/ensureHost.ts` 按退出码认「按 pin 换一版再起」、
 * 按包名拼 `npx` 的坐标，读的一方一个字都不用动。
 */
export { pathsFor, resolveDataRoot } from "./paths.js";
export type { HostPaths } from "./paths.js";
export { HostLifecycle, createHostLifecycle, lifecycleHandlers } from "./lifecycle.js";
export type { HostLifecycleDeps } from "./lifecycle.js";
export {
  HOST_PACKAGE,
  UPGRADE_EXIT_CODE,
  registryHasVersion,
} from "../plugins/upgrades/Upgrades.js";
export { hostVersion, hostVersions } from "./version.js";
export type { Versions } from "./version.js";
export { clearVersionPin, readVersionPin, writeVersionPin } from "./versionPin.js";
export type { VersionPin } from "./versionPin.js";
