export { pathsFor, resolveDataRoot } from "./paths.js";
export type { HostPaths } from "./paths.js";
export {
  HOST_PACKAGE,
  UPGRADE_EXIT_CODE,
  registryHasVersion,
} from "../plugins/upgrades/Upgrades.js";
export { hostVersion, hostVersions } from "./version.js";
export type { Versions } from "./version.js";
export { clearVersionPin, readVersionPin, writeVersionPin } from "./versionPin.js";
export type { VersionPin } from "./versionPin.js";
