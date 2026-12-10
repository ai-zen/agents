/**
 * 通知域：写给用户看的短句子，一行一条，落库。
 *
 * 它与消息流是两条通道：通知不进历史、不占上下文、不进请求体。写入方是宿主自己（撞线、交接失败、
 * 崩溃那几处），客户端只读与清 —— 所以这一域没有客户端能调的写入过程。
 * 这里会出什么错：把通知拼进某条 assistant 的正文，模型下一轮会把它当成自己说过的话读回来。
 */
import { generateMessageId } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import type { NoticeLevel, NoticeRow } from "./records.js";

export type NoticeDeps = Pick<App, "store" | "sessions">;

/** 写一条通知要给的几格：`durationMs: null` 是永久，`sessionId` 不给就是全局 */
export interface NewNotice {
  readonly level: NoticeLevel;
  readonly code: string;
  readonly message: string;
  readonly durationMs: number | null;
  readonly sessionId?: string;
}

export class Notices {
  constructor(private readonly app: NoticeDeps) {}

  /**
   * 写一条，交回落库的那一行。
   * 挂在某一段会话名下的那一条，写完之后从那段会话的订阅上推出去；全局的几条不上流 ——
   * 它不属于任何一段，推到哪一条流上都是错的。
   * 这里会出什么错：没有活物就不推，客户端于是要等到下一次读 `notice.list` 才看见它 ——
   * 关掉的那一段会话本来就没有订阅挂在上面，这一处不是缺口，是「没人听」。
   */
  push(input: NewNotice): NoticeRow {
    const row: NoticeRow = {
      id: generateMessageId(),
      level: input.level,
      code: input.code,
      message: input.message,
      durationMs: input.durationMs,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      createdAt: Date.now(),
    };
    this.app.store.notices.put(row);
    this.emit(row);
    return row;
  }

  /** 不给 `sessionId` 就是全部；给的那一段只读它自己的，全局的那几条不在里面 */
  list(sessionId?: string): NoticeRow[] {
    return sessionId === undefined
      ? this.app.store.notices.list()
      : this.app.store.notices.listBySession(sessionId);
  }

  /**
   * 清：不给 `sessionId` 就清全部（含全局的），给的那一段只清它自己的。
   * 确认在客户端做：这里多一个 `confirm` 参数只是把同一件事在两处各判一遍，而两处迟早会对不上。
   */
  clear(sessionId?: string): void {
    if (sessionId === undefined) this.app.store.notices.clear();
    else this.app.store.notices.clearBySession(sessionId);
  }

  /**
   * 会话级的那一条从那段会话的订阅上出去。
   * 活物那一个 promise 可能已经因为别的原因在收尾：这里只管把这一片递过去，不参与它的结局 ——
   * 通知写不写得进订阅，与那一段会话叫不叫醒得起来是两件事。
   */
  private emit(row: NoticeRow): void {
    const sessionId = row.sessionId;
    if (sessionId === undefined) return;
    const live = this.app.sessions.get(sessionId);
    if (live === undefined) return;
    void live.then(
      (session) => session.emitUpdate({ sessionUpdate: "_notice", notice: row }),
      () => undefined,
    );
  }
}
