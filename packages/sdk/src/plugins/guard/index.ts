/**
 * 防护这一模块的插件入口（`TRD.md` §6.1 / §9）。
 *
 * 模块表里这一格写的是：`guard` 提供 `app.guard`，路由组「设置防护线与两条阈值那一条」，自带
 * 「会话行与定义上的扩展字段（防护线）」与「内循环开始那一档的守卫中间件」。所以这一颗装的是四样东西：
 *
 * - `app.provide("guard", ...)`：根上那份服务（读作 `app.guard`）。判定、簿子、写那两格都在它身上；
 * - `app.rows.claim("definition", guardDefinitionCells)`：认领定义上那一格（这条定义的防护线）。
 *   装了这一颗，写进来的那一份定义才要求那一个数，两条线的大小关系也在那一处判（`§4.2` / `§4.3`）；
 * - `app.pipeline("innerLoopStart").use(...)`：内循环开始那一档的守卫中间件。返回到线那一句就是
 *   「拒绝这一次请求」（`§6.2` 的拒绝形状：内核报一条 `denied` 事实，不当失败），返回 `undefined`
 *   就是没意见；
 * - `app.routes.register(...)`：`session.updateThresholds` 进**模块表**（`§10`：那一条在模块表里，
 *   不在核心表里）。不装这一颗，`app.guard` 与这条过程就真的不存在，核心代码里也不出现它的名字。
 *
 * `requires: ["handoff"]` 是**真依赖**，不是排版的方便，两条理由：
 * 1. 两条阈值怎么从三层折出来只有一处（`handoff/thresholds.ts` 的 `thresholdsOf`）—— 防护线与交接线
 *    读的是同一份折法。两处各写一遍读法的话，用户在行上设的覆盖只对其中一条生效，而那种分叉不会报错；
 * 2. 会话行上那三格（自动交接开关、两条阈值线）由交接模块认领（`handoff/cells.ts`）：这一颗写的那两格
 *    落在同一袋 `ext.handoff` 里，认领方不在，写进去的那两格抬不到线上。
 *
 * 这几件事的次序有一条要求：**服务先造好**，中间件与过程实现用的是同一个对象 —— 簿子在那一个对象上，
 * 两处各造一份就是两本账。`app.guard` 这个名字在类型上不存在（`App` 不认识任何一个模块名，`§9`），
 * 所以这一颗在 `install` 里把对象拿在手上，不从根上再读一遍。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { Guard } from "./Guard.js";
import { guardDefinitionCells } from "./cells.js";
import { guardHandlers, guardProcedures } from "./procedures.js";

export { GUARD_BLOCKED_NOTICE_CODE, Guard } from "./Guard.js";
export type { GuardDeps, ThresholdWrites } from "./Guard.js";
export { DEFAULT_GUARD_LINE, GUARD_EXT_KEY, guardDefinitionCells } from "./cells.js";
export { guardHandlers, guardProcedures } from "./procedures.js";

export const guard: Plugin = {
  id: "guard",
  requires: ["handoff"],
  install(app: App): void {
    const service = new Guard(app);
    // 认领定义行上那一格（防护线）：`app.guard` 一挂上就说明那一格有人认领
    app.rows.claim("definition", guardDefinitionCells);
    // 挂模块：读作 `app.guard`。交回的就是上面那一个对象（`provide` 只把它记进模块表并挂到根上）
    app.provide("guard", () => service);
    app.pipeline("innerLoopStart").use(async (ctx, next) => {
      const denied = service.judge(ctx.agent);
      // 没意见时把这一档交给下一道：不调 `next()` 就是**短路**（`§6.2`），守卫放行不该把这一档截断，
      // 后面登记的中间件（别人家的）也还要跑
      if (denied === undefined) return await next();
      return denied;
    });
    // 表与实现一起登记：`listen` 那一处会把实现并进核心实现表（`server/trpc.ts`），重名在装配期抛
    app.routes.register(guardProcedures, guardHandlers(service));
  },
};
