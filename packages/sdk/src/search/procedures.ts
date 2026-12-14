/**
 * 搜索域的两条过程：按正文搜消息、按名字搜会话。
 *
 * 名字与形状照旧版（`reference/agents/packages/host/src/modules/api/search.ts:26-38`）：入参里
 * `keyword` 与 `limit` 都必填，`limit` 是正整数 —— 旧版既没有缺省值也没有上限（`:31`、`:37` 的
 * `z.number().int().positive()`），本仓照抄，不在这里另加一个上限。
 *
 * 出参两条都是**数组**：报「排第几」「一共几条」由客户端按手里那一批算，不另加一层包装。
 */
import { z } from "zod";

import { procedure, type HandlersOf } from "../link/Procedures.js";
import type { App } from "../app/App.js";
import { sessionWireRowOf, sessionWireRowSchema } from "../session/records.js";
import { searchHitSchema } from "./records.js";
import { keywordOf } from "./text.js";

/**
 * `scope` 不给就是全库。两个分支写成联合而不是两个可选字段：两个都能省略时，类型上分不出
 * 「只要这一段」与「全库」（`modules/api/search.ts:28-30` 的同一份）。
 */
export const searchProcedures = {
  "search.messages": procedure({
    kind: "query",
    input: z.object({
      keyword: z.string(),
      scope: z
        .union([z.object({ sessionId: z.string() }), z.object({ workspaceId: z.string() })])
        .optional(),
      limit: z.number().int().positive(),
    }),
    output: z.array(searchHitSchema),
  }),
  /**
   * 按名字搜会话。旧版这一条没有 `.output()`（`modules/api/search.ts:52-58`：会话过 wire 的形状
   * 已经声明在 `session.list` 上，再写一份就是第二份），出参由 tRPC 从返回类型推成
   * `SessionRecord[]`。本仓的过程表要求每条都指名出参，于是把那份行形状直接借过来
   * （{@link sessionWireRowSchema}，与 `session.list` 用的是同一份）—— 形状本身仍是旧版那一条。
   */
  "search.sessions": procedure({
    kind: "query",
    input: z.object({
      keyword: z.string(),
      workspaceId: z.string().optional(),
      limit: z.number().int().positive(),
    }),
    output: z.array(sessionWireRowSchema),
  }),
} as const;

export function searchHandlers(app: App): HandlersOf<typeof searchProcedures> {
  return {
    /**
     * 空关键词不查，直接回空：与旧版 `SearchService.messages` 同一处置
     * （`reference/.../modules/search/service.ts:16-19`）。
     */
    "search.messages": ({ keyword, scope, limit }) => {
      const searched = keywordOf(keyword);
      return searched === undefined ? [] : app.store.search.messages(searched, scope, limit);
    },

    /**
     * 同上。会话行交出去之前把那三格从 `ext` 里抬到顶格（{@link sessionWireRowOf}）：旧版这三格是
     * 行上的正式字段，读的一方按旧版那一格取。
     */
    "search.sessions": ({ keyword, workspaceId, limit }) => {
      const searched = keywordOf(keyword);
      if (searched === undefined) return [];
      return app.store.search
        .sessions(searched, workspaceId, limit)
        .map((row) => sessionWireRowOf(app.rows.claims("session"), row));
    },
  };
}
