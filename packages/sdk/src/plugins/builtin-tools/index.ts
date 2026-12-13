/**
 * 插件包：出厂的那一把把工具（`TRD.md` §6.1 的第一颗真插件）。
 *
 * 它只做一件事：把出厂工具那个来源登记进根上（§5.1 的「来源」那一档）。今天它是整个插件口上唯一的
 * 真装进来的那一颗 —— `app.pipelines` / `app.routes` / `app.modules` 三个登记表的第一个消费者由用例里
 * 那颗 `probe` 顶着（`app/Plugin.test.ts`），而这里这一颗走的是「来源」那一格：工具清单是它的产出，
 * 不是它挂在根上的具名服务，所以它不 `provide`、也不 `register` 路由。
 *
 * 为什么它必须排在所有来源的最前面：`Sources` 去重是**后注册者胜**，产品次序是「内置最弱 —— 用户自己
 * 写一把 `rm` 就是真会被用到的那个」（`ACCEPTANCE.md` 5.15）。这一颗装早一步，那个次序才对。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { builtinSource } from "../../builtin/BuiltinSource.js";

export const builtinTools: Plugin = {
  id: "builtin-tools",
  install(app: App): void {
    app.sources.register(builtinSource(app));
  },
};
