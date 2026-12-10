/** 通知域的两条过程：读与清。写入是宿主自己的事，没有客户端能调的那一条。 */
import { z } from "zod";

import { procedure, type HandlersOf } from "../api/Procedures.js";
import type { App } from "../app/App.js";
import { noticeRowSchema } from "./records.js";

export const noticeProcedures = {
  "notice.list": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string().min(1).optional() }),
    output: z.object({ notices: z.array(noticeRowSchema) }),
  }),
  "notice.clear": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1).optional() }),
    output: z.object({}),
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
  };
}
