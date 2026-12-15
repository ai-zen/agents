/**
 * 交接这一模块的插件入口（`TRD.md` §6.1 / §9）。
 *
 * 模块表上这一格写的是：`handoff` 提供 `app.handoff`、路由组「`host.handoff.*` 与设置交接线那一条」、
 * 自带「自己的存储组；会话行与定义上的扩展字段（交接线、自动交接开关）」。所以这一颗装的是四样东西，
 * 四个口各一样（`§6.1` 那张表）：
 *
 * - `app.rows.claim("session", handoffRowCells)` 与 `claim("definition", handoffDefinitionCells)`：
 *   认领会话行上那三格（自动交接开关、两条阈值线）与定义行上那一格（这条定义的交接线）。这个口的
 *   **第一个真消费者**，行过线时 `session/records.ts` / `definition/records.ts` 按认领把那一袋折到顶格
 *   —— 于是「装不上这个模块，行上就没有那几格」（§4.2）是结构性的，不是一句口头约定；定义那一格
 *   同时声明了「文件里读 `tokenThresholds.handoff`、写盘之前那一判」（§4.3）；
 * - `app.provide("handoff", ...)`：根上那份服务（读作 `app.handoff`）与握手那一格
 *   （`host.initialize` 的 `modules`）报的就是它；
 * - `app.pipeline(stage).use(...)`：交接这一模块的全部**干预** —— `idle` 那一档的自动交接、
 *   `toolStart`（能拒）与 `toolEnd` / `outerLoopStart` / `outerLoopEnd` / `abort` / `stop` / `kill`
 *   那几档的交接门。它们此前是 `Sessions.bootstrap` 里 `agent.use(...)` 挂上去的钩子，搬进来之后
 *   `session/` 那三个文件里一个交接的名字都不出现（§9 末句）；
 * - `app.routes.register(...)`：`handoff.start` / `handoff.cancel` / `handoff.status` 与
 *   `session.updateAutoHandoff` 进**模块表**（§10：它们不在核心表里）。不装这一颗，这四条名字与
 *   `app.handoff` 就真的不存在。
 *
 * 还有两个观察（`app.on`，`§6.1` 的第二个口）：`agent.removed` 与 `session.removed` —— 按会话 id 记的
 * 几本账跟着这两件事摘（理由在 `Handoff.forget` / `Handoff.forgetAgent` 那两段话）。
 *
 * 次序：这一颗是三颗东西装进**一折**（`app.pipelines.hooks()`），所以它们之间的相对次序由这里几次
 * `use` 的先后定死，不再由 `Sessions.bootstrap` 里那几行 `agent.use` 定。阶段之间没有次序依赖
 * （阶段名就是钩子名，各档各的链）：`idle` 与 `toolStart` 不在同一格，交接门与素材出网
 * （`asset/transport.ts`，仍在 `bootstrap` 里直接 `agent.use`）也不在同一格。
 */
import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { autoHandoffHooks } from "./Auto.js";
import { handoffDefinitionCells, handoffRowCells } from "./cells.js";
import { type HandoffGate, sessionIdOf } from "./Gate.js";
import { handoffHandlers, handoffProcedures } from "./procedures.js";
import { textOf } from "../../app/document.js";
import { Handoff } from "./Handoff.js";

export { Handoff } from "./Handoff.js";
export type { HandoffDeps } from "./Handoff.js";
export { DEFAULT_HANDOFF_LINE, HANDOFF_EXT_KEY, handoffDefinitionCells } from "./cells.js";

export const handoff: Plugin = {
  id: "handoff",
  install(app: App): void {
    // 服务先造好：下面那一折与那几条过程用的是同一个对象（两处各造一份就是两本账，见 `Handoff`）
    const service = new Handoff(app);
    // 认领在前：`app.handoff` 一挂上就说明这几格有人认领，行过线时才折得上
    app.rows.claim("session", handoffRowCells);
    app.rows.claim("definition", handoffDefinitionCells);
    // 挂模块：读作 `app.handoff`。交回的就是上面那一个对象（`provide` 只把它记进模块表并挂到根上）
    app.provide("handoff", () => service);

    /*
     * ① 自动交接：`idle` 那一档（这一批跑完了、队列也空了）。它判的是「这一段上一次回答带上去多少
     * 输入」，那一刻正是判线的时刻 —— 内循环可能还要接着跑工具、队列里可能还压着别的投递。
     * 这一档不能拒，返回值没人读；中间件照旧调 `next()`，把这一档交给后面登记的那几道。
     */
    const auto = autoHandoffHooks(app);
    app.pipeline("idle").use(async (ctx, next) => {
      auto.onIdle(ctx);
      return await next();
    });

    /*
     * ② 交接门：`toolStart` 那一档**能拒**（`DENIABLE_HOOKS`，`§6.2` 的「拒绝」），其余几档只观察。
     *
     * `toolStart` 的判决与 `guard` 那一颗同一个形状：门说「这一下不许」时交回一句字符串 —— 内核把它
     * 当成那条 tool 消息的正文回给模型（软拒，模型读到引导自己转回正题），并报一条 `denied` 事实，
     * 不当失败；门没意见时才调 `next()`，别处登记的中间件也还要跑。
     */
    app.pipeline("toolStart").use(async (ctx, next) => {
      const denied = gateOf(service, ctx)?.onToolStart(ctx);
      if (denied === undefined) return await next();
      return denied;
    });
    /*
     * 剩下六档都是「只观察」：这一趟的四格结局（`Gate.ts` 的 `SelfHandoffOutcome`）与「这一批带着
     * 交接指令」那一格由它们报出来。没有这一份门（这一趟没在交接）就让行 —— `gateOf` 交回
     * `undefined` 正是「这一段此刻没有门」。
     */
    app.pipeline("toolEnd").use(async (ctx, next) => {
      gateOf(service, ctx)?.onToolEnd(ctx);
      return await next();
    });
    app.pipeline("outerLoopStart").use(async (ctx, next) => {
      gateOf(service, ctx)?.onOuterLoopStart(ctx);
      return await next();
    });
    app.pipeline("outerLoopEnd").use(async (ctx, next) => {
      gateOf(service, ctx)?.onOuterLoopEnd();
      return await next();
    });
    app.pipeline("abort").use(async (ctx, next) => {
      gateOf(service, ctx)?.onAbort();
      return await next();
    });
    app.pipeline("stop").use(async (ctx, next) => {
      gateOf(service, ctx)?.onStop();
      return await next();
    });
    app.pipeline("kill").use(async (ctx, next) => {
      gateOf(service, ctx)?.onKill();
      return await next();
    });

    /*
     * ③ 按会话记的那几本账跟着两件事摘（`§6.4`：已经发生的事，观察者只观察）。
     *
     * `agent.removed` 与 `session.removed` 分工不同：前者说的是**执行体**没了（关掉、换定义重装 —— 同一
     * 段会话还在），后者说的是**行**没了（这一段真的没了）。所以前一件只摘门那一份，后一件连「问过
     * 没有」那几格一起摘。两件都在 `emitFact` 的派发栈上跑，抛错只记一行、不改已发生的事实。
     */
    app.on("agent.removed", (event) => {
      const sessionId = textOf(event.sessionId);
      if (sessionId === undefined) return;
      service.forgetAgent(sessionId);
    });
    app.on("session.removed", (event) => {
      const sessionId = textOf(event.sessionId);
      if (sessionId === undefined) return;
      service.forget(sessionId);
    });

    // ④ 四条过程进**模块表**（`§10`）。表与实现一起登记，`listen` 那一处会把实现并进核心实现表 ——
    // 不装这一颗，线上就没有这四个名字
    app.routes.register(handoffProcedures, handoffHandlers(app));
  },
};

/**
 * 这一段那一份门（`HandoffGates` 的账）。
 *
 * 认不出「这一段」（执行体上没有会话 id）时没有门可转 —— 那是交接本来就不涉及的那一类执行体，
 * 理由在 `plugins/handoff/Gate.ts` 的 `sessionIdOf` 那一段。门自己那几个钩子在没 `arm` 时第一句也是
 * 「没在交接就返回」，两道让行说的是同一件事。
 */
function gateOf(service: Handoff, ctx: { readonly agent?: Agent }): HandoffGate | undefined {
  const sessionId = sessionIdOf(ctx.agent);
  return sessionId === undefined ? undefined : service.gateAt(sessionId);
}
