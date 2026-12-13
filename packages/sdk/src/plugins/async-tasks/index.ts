/**
 * 后台任务这一模块的插件入口（`TRD.md` §6.1 / §9）。
 *
 * 两口都用上了，各有各的用处：
 *
 * - `app.provide("tasks", …)` 交出模块服务 `app.tasks`（起任务、拿 id、取消、投递都在它手上）；
 * - `app.sources.register(…)` 交出两把工具（`async_exec` / `async_timeout`）。工具是模型的入口，它不进
 *   `app.<name>` 那一格 —— 那一格说的是「这台宿主装着哪些服务」，不是「模型手上有哪些工具」。
 *
 * 为什么实例先造、再把同一份交出去两次：`provide` 的工厂每次调用都造一个新的，而来源手上的那一个
 * 必须是 `app.tasks` 这同一个对象 —— 两个实例就是两张在途表，`cancel` 与「会话没了就收」会看漏另一半。
 *
 * 这一颗今天**不由 `App` 自己装**：插件清单是宿主的产品决定（§12），而整张清单正在搬到
 * `packages/host`。宿主清单里它该排在**`builtin-tools` 之后、用户工具与技能之前**：
 *
 * - 在 `builtin-tools` 之后，是因为 `Sources` 去重是**后注册者胜**，而两个名字与出厂那批不撞 ——
 *   位置只影响「撞名时谁说话」，出厂工具是最弱的那一档（`ACCEPTANCE.md` 5.15）；
 * - 在用户工具、技能、MCP、子代理**之前**，是为了同一个理由的另一半：用户在 `tools/` 里自己写
 *   一把 `async_exec` 时，说话的是他那一个（5.15「用户自己写一把 `rm` 就是真会被用到的那个」）；
 * - 与 `builtin-tools` 之间不夹别的来源就够了；与 `handoff` 的先后无关 —— 两者不打招呼（认领行
 *   扩展格与登记来源是两张表）。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { AsyncTasks } from "./AsyncTasks.js";
import { asyncTaskSource } from "./AsyncTaskSource.js";

export const asyncTasks: Plugin = {
  id: "async-tasks",
  install(app: App): void {
    const tasks = new AsyncTasks(app);
    app.provide("tasks", () => tasks);
    app.sources.register(asyncTaskSource(tasks));
  },
};
