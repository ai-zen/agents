/**
 * 表单域的两条过程：`form.list`（这一段挂着哪几张要人填的表）与 `form.answer`（三态作答）。
 *
 * 名字、入参、出参照旧版（`reference/agents/packages/host/src/modules/api/form.ts:43-59`）：
 * - `form.list` 收 `{ sessionId }`、交回一个数组；今天最多一条（`form/registry.ts` 文件头第 2 条：
 *   一段会话同时只挂一张），形状照旧版留着数组（客户端按数组画）；
 * - `form.answer` 收 `{ formId, answer }`、交回那一份**答之前**的表（`formRequestSchema`）。答完就没了：
 *   这一次调用返回的是那份表单在答之前的样子，之后按 id 已经查不到它（`form/registry.ts` 的 `answer`）。
 *   旧版出参就是这一份，不是「答完之后的表单」—— 答完之后没有表单可言。
 *
 * 形状只有 `form/types.ts` 一处：旧版在 `modules/api/form.ts:17-31` 另抄了一份 zod，两处都得跟着改；
 * 本仓这一份直接读那一处的 schema，出入参因此不会与登记表里那一份分家。
 *
 * 这一域没有第三条「读出某一张」：挂着的都在 `form.list` 里，答过的没有第二份可读。
 */
import { z } from "zod";

import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { formAnswerSchema, formRequestSchema } from "./types.js";

export const formProcedures = {
  "form.list": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.array(formRequestSchema),
  }),
  /**
   * 作答。`accept` 的内容按它自己那张表校验一遍，形状不对是 `invalid-params`（码
   * `form-answer-invalid`）；id 认不出来（不存在，或者已经答过了）是 `not-found`（码
   * `form-missing`），那一句话把「可能已经答过了」说出来 —— 客户端据此把面板收掉，而不是重试。
   */
  "form.answer": procedure({
    kind: "mutation",
    input: z.object({ formId: z.string(), answer: formAnswerSchema }),
    output: formRequestSchema,
  }),
} as const;

export function formHandlers(app: App): HandlersOf<typeof formProcedures> {
  return {
    "form.list": ({ sessionId }) => app.forms.list(sessionId),
    "form.answer": ({ formId, answer }) => app.forms.answer(formId, answer),
  };
}
