/**
 * 技能：四层目录里的那些 `SKILL.md`，装配上只贡献一把 `load_skill`。它按目录读写盘，所以发现排在这个
 * 目录第一次被要的时候（`Workspace.discover`），候选只有一份。
 *
 * 一个插件只做一件事：把这一份来源登记到根上（`app.sources.register`）。来源的先后次序由宿主装插件的
 * 次序决定 —— 宿主的清单就是产品次序（`TRD.md` §5.3、§12）。
 *
 * 这里会出什么错：把这份登记搬回 `App` 的构造器里。那样「这台宿主有哪些来源」就不再是产品决定，
 * 而没有插件的宿主也会带着一堆它用不上的来源去读盘。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { skillSource } from "../../skills/SkillSource.js";

export const skills: Plugin = {
  id: "skills",
  install(app: App): void {
    app.sources.register(skillSource(app));
  },
};
