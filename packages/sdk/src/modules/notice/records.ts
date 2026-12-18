/** 通知行：一行一条，`message` 是产生那一刻渲染好的成品句子。行形状由 schema 派生，存储与线上读的是同一份。 */
import { z } from "zod";

/**
 * 一行通知。
 *
 * `durationMs` 为 `null` 是「永久」：只能手动清，重启之后还在。要自己消失的那几条给秒数。
 * 不给 `sessionId` 就是全局的：它不属于任何一段会话，所以不上任何一条订阅的流。
 * 这里会出什么错：把 `message` 存成「键 + 参数」、到出口再按语言渲染 —— 前提是同一个进程里同时
 * 存在几种语言，这个前提不存在；代价只是用户之后改了语言，旧通知保留旧语言。
 */
export const noticeRowSchema = z.object({
  id: z.string(),
  /**
   * 语气。`success` 是旧版那四个取值里的一个（`reference/agents/packages/host/src/modules/api/notice.ts:12`）：
   * 本仓今天没有写这一档的地方，但读的一方按旧版写，schema 不许比旧版窄一格 —— 窄了的那一档
   * 遇到旧库里的一行就是整条 `notice.list` 解析失败，而不是一条通知看不见。
   */
  level: z.enum(["info", "success", "warning", "error"]),
  /** 给客户端做条件判断、给日志分类；文案怎么改这一格都不动 */
  code: z.string(),
  /**
   * 挂在哪一段会话名下；没有这一格就是全局的。
   * 两档「没有」都收：旧版这一格是 `z.string().nullable()`（`notice.ts:16`，全局通知写的就是 `null`），本仓
   * 写的是「这一格不出现」。今天出口仍按本仓那一档（不写 `null`），但读的一方不该因此被拒。
   */
  sessionId: z.string().nullable().optional(),
  message: z.string(),
  durationMs: z.number().nullable(),
  createdAt: z.number(),
});

export type NoticeRow = z.infer<typeof noticeRowSchema>;

/** 一条通知的三个档次：给人看的语气，不给分支用 */
export type NoticeLevel = NoticeRow["level"];
