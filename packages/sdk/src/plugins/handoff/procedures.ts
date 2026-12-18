/**
 * 交接域的三条过程（+ 一条读态）：`handoff.start` 与 `handoff.cancel`，以及写行上那一条
 * `session.updateAutoHandoff`。
 *
 * 名字与入参照旧版（`reference/agents/packages/host/src/modules/api/handoff.ts:47-83`）：`start` 收
 * `{ sessionId, mode?, kind? }`、交回 `{ sessionId }`；`cancel` 收 `{ sessionId }`。两者分成两条过程、
 * 不合成一条「切换交接态」：它们碰的东西方向相反（取消要中止、开跑什么开关都不碰），合并之后调用方
 * 必须再告诉宿主「这一次是哪种」，那等于把两件事放进一个参数（旧版那一处注释）。
 *
 * `session.updateAutoHandoff` 从核心表搬到这里（`TRD.md` §10：设置交接线那一条在**模块表**里，不在
 * 核心表里）—— **线上名字、入参、出参一格没改**，变的只是这条名字由谁登记：不装 `handoff` 这一颗
 * 插件，这条过程就真的不存在（`§9` 末句），而客户端那一侧一个字都不用动。
 *
 * 这一档两档都在：`document` 只写文档（片一那一路），`swap` 写完再把记忆换掉（`plugins/handoff/Swap.ts`）。
 * 两档的入参、判据、交接态、取消口完全一样 —— 分岔只在写完之后那一步，所以这里也不分成两条过程：
 * 调用方挑的是同一件事的两个程度，不是两件事。
 *
 * `handoff.status` 是本仓加的：旧版没有这条过程，它靠 `session.handoff` 那一对事件说「在交接」。
 * 事件那一路本仓换成了 `session.update` 上的 `_handoff { handingOff }` 那一片；而「此刻在不在交接」
 * 本来就是只读的，所以另给一条查询 —— 少它的话，取消之后客户端没有任何办法确认按停生效了。
 */
import { z } from "zod";

import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { sessionWireRowSchema } from "../../modules/session/records.js";
import { Handoff } from "./Handoff.js";
import { cancelDocument, startDocument } from "./Document.js";

/**
 * 执行者两档（旧版 `handoff.ts:12-16` 的 `handoffMode`）：`self` 是这一段自己的 agent 接着写，
 * `summary` 是另起一台一次性执行体拿序列化的历史去摘。
 */
const handoffModeSchema = z.enum(["self", "summary"]);

/**
 * 这一趟动到什么程度（旧版 `handoff.ts:18-25` 的 `handoffKind`）。缺省是 `swap`，与旧版同一个值 ——
 * 用户按「交接」要的是换记忆那一件事，只写文档是它的前半截。旧客户端每一处都显式给 `kind`
 *（`reference/cli/src/session.ts:392-400`），别的读者照旧版不给：缺省反成 `document` 的话，那一按
 * 只写出一个文档、记忆没换，而回执与通知都说「交接完成」。缺省值只有一处（`Document.ts` 的
 * `DEFAULT_HANDOFF_KIND`），这里只是把那一格放进线上入参。
 */
const handoffKindSchema = z.enum(["document", "swap"]);

export const handoffProcedures = {
  /** 开跑。回得快与交接跑得快不快无关：交接是一整次模型调用，收口看通知（`handoff_document` / `handoff_failed`） */
  "handoff.start": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),
      mode: handoffModeSchema.optional(),
      kind: handoffKindSchema.optional(),
    }),
    output: z.object({ sessionId: z.string() }),
  }),
  /**
   * 用户按了停。出参比旧版多一格 `cancelled`：这一趟已经跑完（或者根本没在交接）时是 `false` ——
   * 调用方要能分清「按停生效了」与「按停的时候已经没有什么可停的」。
   */
  "handoff.cancel": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string(), cancelled: z.boolean() }),
  }),
  /** 这一段此刻在不在交接（内存里那一格，不落库：这一趟没了它也就没了） */
  "handoff.status": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string(), handingOff: z.boolean() }),
  }),
  /**
   * 自动交接开关。形状照旧版（`reference/agents/packages/host/src/modules/api/session.ts:169-176`：
   * 入参 `{ sessionId, autoHandoff: z.boolean() }`，出参 `{ session }`）。`autoHandoff` 是**必填**的
   * 布尔：两态各有各的意思，省掉的那一次只能猜。
   *
   * 出参是那一行**过线**的形状（{@link sessionWireRowSchema}）：那三格在顶格，名字照旧版 —— 客户端改完
   * 拿回的是改完之后的那一行，不必自己把补丁叠到手里那份快照上。
   *
   * 这一条与那三条 `handoff.*` 不是一组（名字沿用 `session.` 那一族：客户端读的就是这个名），但它是
   * 同一个模块的过程 —— 它写的那一格是交接这一模块认领的 `ext.handoff.autoHandoff`。
   */
  "session.updateAutoHandoff": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string(), autoHandoff: z.boolean() }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
} as const;

/**
 * 三条过程的实现。判据（那这一趟能不能开跑）在 `startDocument` 里：那一处是手动与自动两条路共用的
 * 一份，过程这一层只把入参递过去、把回执摆成线上的形状。
 */
export function handoffHandlers(app: App): HandlersOf<typeof handoffProcedures> {
  return {
    /**
     * 不等结果：`await` 的只是「判据过了、交接态进去了」这一步，真跑的那一趟在后台（与旧版
     * `deps.handoff.start` 同一条口径）。
     */
    "handoff.start": async ({ sessionId, mode, kind }) => {
      await startDocument(app, {
        sessionId,
        ...(mode === undefined ? {} : { mode }),
        ...(kind === undefined ? {} : { kind }),
      });
      return { sessionId };
    },

    /** 中止那一趟；「已取消」那一条通知由那一趟自己的收尾发，不在这里发第二遍 */
    "handoff.cancel": ({ sessionId }) => ({ sessionId, cancelled: cancelDocument(app, sessionId) }),

    "handoff.status": ({ sessionId }) => ({
      sessionId,
      handingOff: app.sessions.isHandingOff(sessionId),
    }),

    /**
     * 写那一格、抬那一行都在服务上一处（`Handoff.updateAutoHandoff`）：写进哪几格、抬到线上那一份
     * 长什么样都是这一颗的事，这一层只把入参递过去。服务从根上取（`Handoff.of`）—— 这一颗的过程表是
     * 这一颗自己登记的，所以取不到它只可能是装配错了。
     */
    "session.updateAutoHandoff": ({ sessionId, autoHandoff }) => ({
      session: Handoff.of(app).updateAutoHandoff(sessionId, autoHandoff),
    }),
  };
}
