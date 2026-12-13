/**
 * 插件：装配单位，一颗就是一个 `install(app)`（`TRD.md` §6.1）。
 *
 * 三格就是全部形状：`id`（装配期唯一，重名抛）、`requires`（要先装上的那几颗）、`install`。
 *
 * 为什么 `install` 是同步的：装配排在 `App` 造好之后、跑起来之前，而四样东西（`provide` / `routes` /
 * `pipeline` / `on`）登记的都是同步的表。留一个 `await` 在这里，「装完了没有」就会有两个答案（装配期
 * 与运行期各一份），而运行期那一份永远说不准。要出网、要读盘的准备交给来源的 `discover` —— 它本来就
 * 是这个形状（`App.start()` 之后、这个目录第一次被要的时候）。
 */
import type { App } from "./App.js";

export interface Plugin {
  readonly id: string;
  /** 装它之前必须先装上的那几颗（按 `id`）；核不上就在装配期抛，见 `App.install` */
  readonly requires?: readonly string[];
  install(app: App): void;
}
