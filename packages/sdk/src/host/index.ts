/**
 * `@ai-zen/agents-sdk/host` 的入口：宿主进程里那些与「这一份产品是什么」无关的正文。
 *
 * 数据根与它的固定位置、升级 pin、三个版本号、停机（含升级那一路的退出码 75）、命令行那一句解析都在
 * 这里。剩下的产品决定只有一处：这一台装哪个根、听哪个端口、装哪些过程 —— 那在 `packages/host` 的
 * 入口里。
 *
 * 升级那三样（退出码、包名、registry 询问）的正文搬到了 `plugins/upgrades/`（`TRD.md` §9：`upgrades`
 * 那一行自带这三样）；这里只是转手 —— `server-client/ensureHost.ts` 按退出码认「按 pin 换一版再起」、
 * 按包名拼 `npx` 的坐标，读的一方一个字都不用动。
 */
export { configFileAt, runHostCli } from "./cli.js";
export type { AssembledApp, AssembleAt, HostCliDeps } from "./cli.js";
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
