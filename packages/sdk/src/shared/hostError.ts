/**
 * 跨线的那一个失败：一个分类、一个业务码、一句成品句子、可选的细节。
 *
 * 分类与 ACP v2 的码一一对应：`invalid-params` ↔ -32602、`not-found` ↔ -32002、
 * `unsupported` ↔ -32601、`cancelled` ↔ -32800、`auth` ↔ -32000、`internal` ↔ -32603。
 * `busy` 是例外：ACP 没有「此刻改不了」这一档，那边落在 -32602（这一次请求不成立，等一等再试）。
 * 分类是给客户端问「这是不是会话不在了」用的；业务码在同一件事上逐个更细。
 */
import { AgentError } from "@ai-zen/agents-core";

import type { BoundaryCode, HostErrorCode } from "../link/errors.js";

export type HostErrorCategory =
  "invalid-params" | "not-found" | "unsupported" | "cancelled" | "auth" | "busy" | "internal";

export class HostError extends Error {
  /**
   * `message` 要写成成品：客户端拿到就上屏。
   * 这里会出什么错：句子写成带占位符的模板、由调用方补参数，每个消费方各拼一遍，
   * 同一件事在命令行与桌面端就成了两句不同的话。
   */
  constructor(
    readonly category: HostErrorCategory,
    /**
     * 业务码，给分支用；同一件事在线上与仓内是同一个码。
     *
     * 收的是码表上的键（`link/errors.ts` 的 `HOST_ERROR_CODES`，外加边界上那两档 `BOUNDARY_CODES`）：
     * 码表只有那一处声明，这里用它当判据，于是**抛点写了一个表上没有的码就当场编不过** ——
     * 而不是等到客户端拿一个谁也不认识的分支键、按它分支的那一段永远进不去。
     */
    readonly code: HostErrorCode | BoundaryCode,
    /** 成品句子：直接能上屏的那一句，不是一个模板 */
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "HostError";
  }
}

/**
 * 把任意来路的错误收成 `internal` 那一类：句子取原错误的，码沿用 `AgentError` 的（它比
 * `internal` 细，日志还认得出是哪一面），来路不是 `AgentError` 时给 `internal`。
 * 原文留在 `cause` 上供日志读；出网那一帧只有句子，栈与原始对象因此不会漏给客户端。
 * 这里会出什么错：来的不是 `Error`（抛了一个字符串或一个裸对象）时 `message` 取不出来，
 * 线上那一帧的句子空着，客户端只能显示一个空行。
 */
export function internalError(cause: unknown): HostError {
  const code = cause instanceof AgentError ? cause.code : "internal";
  const message = cause instanceof Error ? cause.message : String(cause);
  const error = new HostError("internal", code, message);
  error.cause = cause;
  return error;
}
