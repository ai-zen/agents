/**
 * agent 之间通信那四把（开一段对等会话 / 投一句话 / 看状态 / 唤醒）属于会话域，但它们是**可选能力**：
 * 一个不想让 agent 互相开会话的宿主可以不装（`TRD.md` §5.1 的来源表 + §6.5）。不装的时候四把工具
 * 就不存在 —— 这与「装了但权限禁掉」在两件事上不同：后者模型看得见名字，前者看不见。
 *
 * 一个插件只做一件事：把这一份来源登记到根上（`app.sources.register`）。来源的先后次序由宿主装插件的
 * 次序决定 —— 宿主的清单就是产品次序（`TRD.md` §5.3、§12）。
 *
 * 这里会出什么错：把这份登记搬回 `App` 的构造器里。那样「这台宿主有哪些来源」就不再是产品决定，
 * 而没有插件的宿主也会带着一堆它用不上的来源去读盘。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { peerSessionSource } from "../../session/peers/PeerSessionSource.js";

export const peerSessions: Plugin = {
  id: "peer-sessions",
  install(app: App): void {
    app.sources.register(peerSessionSource(app));
  },
};
