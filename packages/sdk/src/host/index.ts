/**
 * `@ai-zen/agents-sdk/host` 的入口：宿主进程里那些与「这一份产品是什么」无关的正文。
 *
 * 数据根与它的固定位置、升级 pin、三个版本号、停机与升级（含退出码 75）、命令行那一句解析都在这里。
 * 剩下的产品决定只有一处：这一台装哪个根、听哪个端口、装哪些过程 —— 那在 `packages/host` 的入口里。
 */
export { configFileAt, runHostCli } from "./cli.js";
export type { AssembledApp, AssembleAt, HostCliDeps } from "./cli.js";
export { pathsFor, resolveDataRoot } from "./paths.js";
export type { HostPaths } from "./paths.js";
export {
  HostLifecycle,
  UPGRADE_EXIT_CODE,
  HOST_PACKAGE,
  createHostLifecycle,
  lifecycleHandlers,
  registryHasVersion,
} from "./lifecycle.js";
export type { HostLifecycleDeps } from "./lifecycle.js";
export { hostVersion, hostVersions } from "./version.js";
export type { Versions } from "./version.js";
export { clearVersionPin, readVersionPin, writeVersionPin } from "./versionPin.js";
export type { VersionPin } from "./versionPin.js";
