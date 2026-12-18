/**
 * 通知域的三条过程：读、按一段清、按一条清。写入是宿主自己的事，没有客户端能调的那一条。
 *
 * 入参那一格 `sessionId` 是裸的 `z.string().optional()`，与旧版逐字同形
 * （`reference/agents/packages/host/src/modules/api/notice.ts:21` 的 `scopeInput`）：这一格只按
 * 「哪一段」认，空串的结局与该会话不存在是同一句（读回空、清个空），不该在边界上先被拒一次。
 */
import { z } from "zod";

import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { noticeRowSchema } from "./records.js";

export const noticeProcedures = {
  "notice.list": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string().optional() }),
    output: z.object({ notices: z.array(noticeRowSchema) }),
  }),
  "notice.clear": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().optional() }),
    output: z.object({}),
  }),
  /**
   * 清一条：只认通知 id，回「改动没改动」。
   *
   * 名字与形状照旧版（`reference/agents/packages/host/src/modules/api/notice.ts:57-60`）：入参
   * `{ id: z.string() }`（裸的，没有 `min(1)`）、出参 `{ changed: z.boolean() }`。那条已经不在了
   * 就是没改动 —— 不抛错，也不假装成功（旧版那一句注释：「那条已经不在了就是没改动」）。
   */
  "notice.delete": procedure({
    kind: "mutation",
    input: z.object({ id: z.string() }),
    output: z.object({ changed: z.boolean() }),
  }),
} as const;

export function noticeHandlers(app: App): HandlersOf<typeof noticeProcedures> {
  return {
    /**
     * 读：不给 `sessionId` 就是全部（含全局的），给的那一段只读它自己的。
     * 全局的那几条不并按会话读 —— 按会话读要回答的是「这一段身上有什么」，把不属于它的那几条
     * 混进来，客户端清完这一段之后还会看见别人的东西。
     */
    "notice.list": ({ sessionId }) => ({
      notices: sessionId === undefined ? app.notices.list() : app.notices.list(sessionId),
    }),

    /**
     * 清：不给 `sessionId` 就清全部。清全部会连全局的与其他会话的一起清掉，那句确认在客户端做。
     * 回一个空对象：删完客户端照 `notice.list` 再读一次，两处各答一遍同一件事迟早对不上。
     */
    "notice.clear": ({ sessionId }) => {
      app.notices.clear(sessionId);
      return {};
    },
    /**
     * 清一条：认不出来就是 `changed: false`，不抛 —— 「那条已经不在」与「这次删掉一条」之间只差
     * 一格布尔，客户端据此决定是重读一次还是提示一句。
     */
    "notice.delete": ({ id }) => ({ changed: app.notices.clearOne(id) !== undefined }),
  };
}
