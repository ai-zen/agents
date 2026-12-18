/**
 * 自动交接：越线那一刻判一次，命中了就起一趟**换手**（`kind: "swap"`：写文档 + 换记忆）。
 *
 * 触发只有一个判据、一个时刻（旧版 `agent-plugins/AutoMigratePlugin.ts:125-127`）：
 * **内核的 `onIdle`**（这一批跑完了、队列也空了）读**最近一条 assistant 的 `usage.prompt_tokens`**，
 * 严格大于软线才触发。
 *
 * 为什么是 `onIdle`、不是「这一轮答完了」：交接要在这一段彻底停下来之后才开工 —— 内循环可能还要接着
 * 跑工具、队列里可能还压着别的投递，那些都还在写同一个数组（旧版类注释「为什么落在 `onIdle`」）。
 *
 * 为什么**不用定时器**：状态变化本身就是一个时刻，猜一个毫秒数只会在负载高时早一步、在空闲时晚一步，
 * 而「早一步」意味着交接与正在跑的那一轮撞在一起。
 *
 * 四条口径：
 * - **只判一次线**：`thresholdsOf(...).handoff`（行上 > 定义 > 这一颗的缺省，唯一那一处，与硬线同一个函数）。
 *   这里不读行、不读定义、不缓存快照 —— 用户改完行上那一格，下一次 `idle` 就按新的判；
 * - **`autoHandoff` 只管自动这一条路**：开着就自己起一趟，关着就问一次（`Ask.ts` 那张三选一的表），
 *   手动 `handoff.start` 不看这一格；
 * - **正在交接就别再触发**：交接那一趟自己也会让这一段回到 `idle`，不挡就是「交接触发交接」的无限
 *   递归（旧版 `AutoMigratePlugin.ts:129-131` 的第一层让行）；
 * - **没有去重标记**：自动这一条路起的是换手，换手把整段记忆换掉、用量随之归零，下一次 `idle`
 *   自然判在线下。旧版同一处也是这么成立的（它从来只有「那个数过没过线」这一条判据）。片一曾经在
 *   会话域上垫过一格「自动交接办过一次了」（`document` 那一档不动记忆，不垫就是每轮写一份文档）；
 *   这一片改成换手之后那格拐杖撤掉了 —— 判线仍然只有 `lastPromptTokens` 那一个数。
 */
import type { LifecycleContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { lastPromptTokens } from "../../modules/session/usage.js";
import { describe } from "../../app/document.js";
import { askThenHandoff, hasDeclinedHandoff } from "./Ask.js";
import { handoffCellsOf } from "./cells.js";
import { HANDOFF_FAILED_NOTICE_CODE, startDocument } from "./Document.js";
import { sessionIdOf } from "./Gate.js";
import { thresholdsOf } from "./thresholds.js";

/**
 * 自动交接这一组钩子要的几格：会话域（读行、读「正在交接」、起一趟）、定义与存储（阈值那条线要的两处
 * 入口）、通知（失败那一句），以及表单登记表（软线撞上而自动交接关着时那一张问表）。
 */
export type AutoHandoffDeps = Pick<App, "sessions" | "store" | "definitions" | "notices" | "forms" | "paths" | "log" | "clock" | "ids" | "translator">;

/**
 * 这一组钩子判的是哪一段：行按这一段现读，阈值按这一段现算。
 *
 * 真正交出去的只有这一档钩子（`onIdle`），它从 `ctx.agent` 现认这一段 —— 所以这一格不是一个构造参数，
 * 而是每次判定的一个中间值。
 */
export interface AutoHandoffTarget {
  readonly sessionId: string;
  readonly agentId: string;
}

/**
 * 自动交接的那一档钩子（只有 `onIdle` 一格，`plugins/handoff` 在 `install` 里把它挂成 `idle`
 * 那一档的中间件）。**「按哪一段判」不再是构造参数**：中间件是安装期定下的**一份**（`§6.2`），
 * 那一段从 `ctx.agent` 现认（{@link sessionIdOf}）。
 *
 * 命中之后起的是**换手**（`kind: "swap"`，执行者 `self`：这一段自己写文档，上下文完整）—— 旧版自动
 * 那一条走的也是换手（`AutoMigratePlugin.onIdle` 调 `service.migrate(...)`：写文档 + 换记忆）。换手
 * 成功之后用量归零，因此「越线之后不会每轮产一份文档」不需要任何额外的去重标记。
 *
 * `self` + `swap` 要求这一段有活物（`assertStartable`）与写工具（`writeBySelf`）：两条都是自动这条路
 * 今天的前提，判不过就报一句失败通知，不退化成另一种执行者（旧版同一句：换一个接着写会把一次失败的
 * 交接显示成成功）。
 *
 * 换手那一趟会在交接那一批被取走那一拍关掉输出闸、收口时按收场处置它（`Document.closeGateForTrip` 与
 * `runDocument` 的收口：成与失败开回来，用户按中断那一路停在关着，见账 4.11），并且换完往新记忆里投
 * 一条「接着干」的系统指令（`Document.pushResumeInstruction`）：
 * 触发与产出之间因此可能多一个 `idle`，但那个 `idle` 上「正在交接」还立着（`endHandoff` 在收口最后一步），
 * 这一处不会再触发一次。
 * 这一处不再返回一整个 `AgentHooks`：只交这一档（`onIdle`），挂法由 `plugins/handoff` 在 `install` 里
 * 定（`app.pipeline("idle").use(...)`，`§6.1` 的第一个口）。形态上它仍是 `AgentHooks` 的一份
 * （`onIdle(ctx): void` 就是那一格），所以除了中间件这条路，把它直接交给 `agent.use` 同样成立。
 */
export interface AutoHandoffHooks {
  onIdle(ctx: LifecycleContext): void;
}

export function autoHandoffHooks(app: AutoHandoffDeps): AutoHandoffHooks {
  return {
    onIdle: ({ agent }: LifecycleContext) => {
      // 认不出「这一段」的执行体（一次性执行体）：交接判的全是某一段会话身上的事，没有这一段可判 ——
      // 也没有哪一条路会把它挂到那种执行体上（`app.pipelines.hooks()` 只给会话执行体，见 `sessionIdOf`）
      const sessionId = sessionIdOf(agent);
      if (sessionId === undefined) return;
      // ⓪ 这一段的行没了：没有可判的策略（两条线看行上那一格，也看行上名下那条定义）。这种时候段
      //    正在被删，起一趟交接也只会落在「库上没有这一行」上；不是失败，不必推一条通知
      const row = app.sessions.row(sessionId);
      if (row === undefined) return undefined;
      const target: AutoHandoffTarget = { sessionId, agentId: row.agentId };

      // ① 这一段正在交接：让行。交接回合跑完这一段还会再闲一次，此处不挡就是无限递归
      if (app.sessions.isHandingOff(sessionId)) return undefined;

      // ② 上一次回答的输入用量：只从消息上读（与硬线同一个读法、同一份事实）。一条都没回来过就是
      //    「数不出来」，不判 —— 当成 0 会让每一次 idle 都当成越线
      const used = lastPromptTokens(agent.messages);
      if (used === undefined) return undefined;

      // ③ 两条线现读：行上 > 定义 > 模块的缺省，唯一那一处（`plugins/handoff/thresholds.ts`）。那两处
      //    入口就是「读定义」与「按 id 读一行」，`rows: app.sessions` 让会话域自己按 id 现读
      const lines = thresholdsOf({ definitions: app.definitions, rows: app.sessions }, target);
      // **严格大于**（旧版 `:125` 的 `promptTokens <= handoffTokens` 就返回）：等于线不算越线
      if (used <= lines.handoff) return undefined;

      // ④ 硬线已经越过了：那一次请求护栏当场拒了（`plugins/guard/Guard.ts` 同一个 `used >= guard` 的判据），
      //    已经明确说了一次「这一次没发出去」。硬线不提问 —— 提问是软线那一格的事
      //    （`prd/01-decisions.md:111`「越过防护阈值就是直接报错，跟提问无关」）。
      //    不挡这一句的后果：撞硬线那一刻弹出一张「用哪种方式交接」，看起来像在替用户找退路，
      //    而护栏刚刚说的是「换模型、交接或清历史之后可以接着试」—— 同一拍里两种口气
      //
      //    `lines.guard === null` 是「这一边没有那一格」（防护那一颗没装，或者这一段名下没有定义）：
      //    没有那条线就谈不上越过它，不拦 —— 缺省是那一颗自己的事，不在这里代它补一个数
      if (lines.guard !== null && used >= lines.guard) return undefined;

      // ⑤ 自动交接开着没有：这一格只管自动这条路，手动那一条不看它。
      //    关着就问一次（旧版 `service.ts:556-571` 的 `automaticMode`）：出那张三选一的表、等答复，
      //    按选的那一档开跑，或者记成这一段不再问（4.3 / 4.4 / 4.5）。
      //    `hasDeclinedHandoff` 那一句在问之前：这一段答过「不交接」就不再问第二次 —— 它在 `Ask.ts`
      //    里也判一次，这里先判是为了连一次「问」的开销（建表、推片）都不起。
      //    失败只报一次：连着来两次 `onIdle` 拿到的是**同一趟**，见 {@link reportOnce}
      if (!handoffCellsOf(row).autoHandoff) {
        if (!hasDeclinedHandoff(app, sessionId)) {
          reportOnce(app, sessionId, askThenHandoff(app, target));
        }
        return undefined;
      }

      // ⑥ 起一趟换手：判据在 `startDocument` 里再走一遍（那几条判的是「此刻能不能交」），不过就报一句
      //    —— 这一条路上没有人等结果，收成一行日志等于什么都没说。
      //    去重不在这里：换手把用量归零，下一次 `idle` 自然判在线下（见文件头最后一条口径）
      void startDocument(app, {
        sessionId,
        mode: "self",
        kind: "swap",
      }).catch(failure(app, sessionId));
      return undefined;
    },
  };
}

/**
 * 已经报过失败的那几趟。
 *
 * 撞软线连着来两次时两次 `onIdle` 都走到第 ⑤ 步，而 `askThenHandoff` 交回的是**同一趟**（同一个
 * promise）：两处各挂一次 `.catch` 就会把同一个失败报两遍 —— 用户看到两条一模一样的「交接失败」，
 * 而那一趟只失败了一次。按那一趟认身份：一趟的事只报一条。
 *
 * `WeakSet` 而不是一张按会话记的表：键就是那个 promise，一趟收完之后没人再拿着它，这一格自然跟着
 * 走（同一段会话的下一趟是另一个 promise，因此不会被上一趟挡住）。
 */
const reported = new WeakSet<Promise<void>>();

/** 这一趟的失败只报一次（见 {@link reported}）：报在这一趟自己身上，不报在触发它的那一次 `onIdle` 上 */
function reportOnce(app: AutoHandoffDeps, sessionId: string, trip: Promise<void>): void {
  if (reported.has(trip)) return;
  reported.add(trip);
  void trip.catch(failure(app, sessionId));
}

/**
 * 这一条路上没有人等结果：收成一行日志等于什么都没说，于是报一条永久通知（用户得自己清）。两处共用它
 * —— 自动那一档起不来（第 ⑥ 步）、问答那一趟起不来（第 ⑤ 步），说的是同一件事。
 */
function failure(app: AutoHandoffDeps, sessionId: string) {
  return (cause: unknown): void => {
    // 按这一段会话所属那个项目的语言说（`TRD.md` §18.3）
    const t = app.translator.at({ workspaceId: app.sessions.row(sessionId)?.workspaceId });
    app.notices.push({
      level: "error",
      code: HANDOFF_FAILED_NOTICE_CODE,
      sessionId,
      durationMs: null,
      message: t("交接失败：{reason}", { reason: describe(cause) }),
    });
  };
}
