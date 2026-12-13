/**
 * 子代理：`sub-agents/` 里带 `function` 的那几条定义，一条一把可被委派的工具。它在数据根那一层读的是
 * `definitions`（已经读进来的那几份），只有项目层才自己读盘。
 *
 * 一个插件只做一件事：把这一份来源登记到根上（`app.sources.register`）。来源的先后次序由宿主装插件的
 * 次序决定 —— 宿主的清单就是产品次序（`TRD.md` §5.3、§12）。
 *
 * 这里会出什么错：把这份登记搬回 `App` 的构造器里。那样「这台宿主有哪些来源」就不再是产品决定，
 * 而没有插件的宿主也会带着一堆它用不上的来源去读盘。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { subAgentSource } from "../../subagents/SubAgentSource.js";

export const subAgents: Plugin = {
  id: "subagents",
  install(app: App): void {
    app.sources.register(subAgentSource(app));
  },
};
