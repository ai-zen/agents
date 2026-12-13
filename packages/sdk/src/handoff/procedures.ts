/**
 * 交接域的两条过程（+ 一条读态）：`handoff.start` 与 `handoff.cancel`。
 *
 * 名字与入参照旧版（`reference/agents/packages/host/src/modules/api/handoff.ts:47-83`）：`start` 收
 * `{ sessionId, mode?, kind? }`、交回 `{ sessionId }`；`cancel` 收 `{ sessionId }`。两者分成两条过程、
 * 不合成一条「切换交接态」：它们碰的东西方向相反（取消要中止、开跑什么开关都不碰），合并之后调用方
 * 必须再告诉宿主「这一次是哪种」，那等于把两件事放进一个参数（旧版那一处注释）。
 *
 * 这一档两档都在：`document` 只写文档（片一那一路），`swap` 写完再把记忆换掉（`handoff/Swap.ts`）。
 * 两档的入参、判据、交接态、取消口完全一样 —— 分岔只在写完之后那一步，所以这里也不分成两条过程：
 * 调用方挑的是同一件事的两个程度，不是两件事。
 *
 * `handoff.status` 是本仓加的：旧版没有这条过程，它靠 `session.handoff` 那一对事件说「在交接」。
 * 事件那一路本仓换成了 `session.update` 上的 `_handoff { handingOff }` 那一片；而「此刻在不在交接」
 * 本来就是只读的，所以另给一条查询 —— 少它的话，取消之后客户端没有任何办法确认按停生效了。
 */
import { z } from "zod";

import { procedure, type HandlersOf } from "../api/Procedures.js";
import type { App } from "../app/App.js";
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
  };
}
