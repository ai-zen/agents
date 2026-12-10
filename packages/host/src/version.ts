/**
 * 这一份构建自报的三个版本号：宿主、它捆着的 SDK、SDK 底下的 Core。
 *
 * 三个数都是构建期注入的常量（`rolldown.config.mjs` 的 `define`），运行期一个字节都不读盘：
 * SDK 与 Core 在产物里没有自己的 `package.json`，而宿主的 `version` 子命令、发现文件里那一格与
 * ACP 握手报的必须是同一个数 —— 读盘那一条路只有在源码树里才碰巧成立。
 * 这里会出什么错：把其中一格回落到宿主自己那一份 `package.json`，装出来的包里 SDK 与 Core 会报成
 * 宿主的版本，而三格从此只差一个字。
 */
declare const __HOST_VERSION__: string;
declare const __SDK_VERSION__: string;
declare const __CORE_VERSION__: string;

/** 与 SDK 的 `Versions` 是同一份形状：宿主这一侧不 import 它，免得为了一个类型把紧凑的一层拉长 */
export interface Versions {
  readonly host: string;
  readonly sdk: string;
  readonly core: string;
}

/** `agents-host version` 报的那一个数，也是发现文件里 `version` 那一格 */
export function hostVersion(): string {
  return __HOST_VERSION__;
}

/** 三格一起：握手那一格（`host.initialize`）与 ACP 的 `initialize` 报的都是这一份 */
export function hostVersions(): Versions {
  return { host: __HOST_VERSION__, sdk: __SDK_VERSION__, core: __CORE_VERSION__ };
}
