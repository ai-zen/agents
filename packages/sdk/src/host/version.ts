/**
 * 这一份构建自报的三个版本号：宿主、它捆着的 SDK、SDK 底下的 Core。
 *
 * SDK 与 Core 那两个数取各自包里的常量（`../version.js` 的 `SDK_VERSION` 与
 * `@ai-zen/agents-core` 的 `CORE_VERSION`）—— 它们跟着包走，读一遍就准。
 *
 * 宿主那一个数只有产品说得出来：它是 `packages/host/package.json` 的版本，由那一侧的打包在构建期烘
 * 进来（`packages/host/rolldown.config.mjs` 的 `define` 把 `__HOST_VERSION__` 换成字面量），所以这里
 * 是一个构建期注入的常量名。运行期不读盘：SDK 与 Core 在产物里没有自己的 `package.json`，`version`
 * 子命令、发现文件里那一格与 ACP 握手报的必须是同一个数，而读盘那一条路只有在源码树里才碰巧成立。
 *
 * 这里会出什么错：宿主那一格回落到读盘（或者回落到本包的版本），装出来的包里它报的是别的数，而三格
 * 从此只差一个字。
 */
import { CORE_VERSION } from "@ai-zen/agents-core";

import { SDK_VERSION } from "../app/version.js";

declare const __HOST_VERSION__: string;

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
  return { host: __HOST_VERSION__, sdk: SDK_VERSION, core: CORE_VERSION };
}
