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
  level: z.enum(["info", "warning", "error"]),
  /** 给客户端做条件判断、给日志分类；文案怎么改这一格都不动 */
  code: z.string(),
  /** 挂在哪一段会话名下；没有这一格就是全局的 */
  sessionId: z.string().optional(),
  message: z.string(),
  durationMs: z.number().nullable(),
  createdAt: z.number(),
});

export type NoticeRow = z.infer<typeof noticeRowSchema>;

/** 一条通知的三个档次：给人看的语气，不给分支用 */
export type NoticeLevel = NoticeRow["level"];
