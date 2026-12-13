/**
 * 用户自己的工具：两层 `tools/` 目录里的 `.js` / `.mjs`，一个文件一把工具。它们是从盘上加载的**可执行内容**
 * （`import()` 求值），所以发现排在这个目录第一次被要的时候（`Workspace.discover`），候选只有一个名字。
 * 坏文件只记一句、跳过它自己。排在出厂工具之后：同名的出厂工具让位给用户自己写的那个（账 5.15）。
 *
 * 一个插件只做一件事：把这一份来源登记到根上（`app.sources.register`）。来源的先后次序由宿主装插件的
 * 次序决定 —— 宿主的清单就是产品次序（`TRD.md` §5.3、§12）。
 *
 * 这里会出什么错：把这份登记搬回 `App` 的构造器里。那样「这台宿主有哪些来源」就不再是产品决定，
 * 而没有插件的宿主也会带着一堆它用不上的来源去读盘。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { userToolSource } from "../../usertools/UserToolSource.js";

export const userTools: Plugin = {
  id: "user-tools",
  install(app: App): void {
    app.sources.register(userToolSource(app));
  },
};
