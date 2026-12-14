/**
 * 通知域：写给用户看的短句子，一行一条，落库。
 *
 * 它与消息流是两条通道：通知不进历史、不占上下文、不进请求体。写入方是宿主自己（撞线、交接失败、
 * 崩溃那几处），客户端只读与清 —— 所以这一域没有客户端能调的写入过程。
 * 这里会出什么错：把通知拼进某条 assistant 的正文，模型下一轮会把它当成自己说过的话读回来。
 */
import { generateMessageId } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { configTranslator, type Translator } from "../app/i18n/index.js";
import type { NoticeLevel, NoticeRow } from "./records.js";

export type NoticeDeps = Pick<App, "store" | "sessions" | "config" | "events" | "clock">;

/** 写一条通知要给的几格：`durationMs: null` 是永久，`sessionId` 不给就是全局 */
export interface NewNotice {
  readonly level: NoticeLevel;
  readonly code: string;
  readonly message: string;
  readonly durationMs: number | null;
  readonly sessionId?: string;
}

export class Notices {
  /**
   * 产生通知那一句话用的翻译口：语言在每一次调用时从配置现读（`configTranslator` 的闭包里问的是
   * `config.language` 那一格），所以 `config.update` 写完之后落库的下一条就是新语言，不必重启。
   *
   * 造在这里而不是让每个产生点自己造：产生点手里有的就是 `app.notices` 这一格
   * （`plugins/guard/Guard.ts:58`、`definition/reload.ts:58`、`handoff/Document.ts:860` 这几处都是）。
   * 这里会出什么错：把 `app.config.language` 的**值**在构造器里抄成一个字段传给 `createTranslator`。
   * 这个字段在构造器里造出来是安全的，正是因为它里面没有值 —— 只有一句「到时候问谁」。
   */
  readonly t: Translator;

  constructor(private readonly app: NoticeDeps) {
    this.t = configTranslator(app.config);
  }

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
      createdAt: this.app.clock.now(),
    };
    this.app.store.notices.put(row);
    this.emit(row);
    // 一条事实：通知栏变了（`events.ts` 里本来就有这个名字，此前没有谁发过它）。载荷是那几格
    // 按 id 与档位分得开的东西，不带正文 —— 正文要读的人去 `notice.list`，两处各抄一份迟早对不上
    this.app.events.emit({
      name: "notice.changed",
      noticeId: row.id,
      level: row.level,
      code: row.code,
      sessionId: row.sessionId ?? null,
    });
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
    // 清这件事也有人要观察（例如「清完之后重读一次」）。`sessionId: null` 说的是「全部」，
    // 与 `push` 那一格用同一个约定
    this.app.events.emit({ name: "notice.cleared", sessionId: sessionId ?? null });
  }

  /**
   * 清一条：只认通知 id，交回被清掉的那一行；那条已经不在了就交回 `undefined`。
   *
   * 与 `clear` 分两个方法是旧版线上的分法（`reference/agents/packages/host/src/modules/api/notice.ts:48-60`
   * 的 `delete` 与 `:43-46` 的 `deleteAll`）：三档粒度（一条 / 一段 / 全部）挤进一个入参时，「全部」
   * 只能靠「两格都没给」来认，与「清一条」在类型上分不出来，也就拦不住一次清光。
   * 清掉的那一条不上流：它在订阅那一侧的读者是客户端自己，重读一次比多一种「某条没了」的帧省事。
   */
  clearOne(id: string): NoticeRow | undefined {
    const row = this.app.store.notices.get(id);
    if (row === undefined) return undefined;
    this.app.store.notices.delete(id);
    // 同一件事的另一个粒度：一条被清掉了。带了 id，订阅者能分清是「这一条没了」还是「一片都空了」
    this.app.events.emit({
      name: "notice.cleared",
      sessionId: row.sessionId ?? null,
      noticeId: id,
    });
    return row;
  }

  /**
   * 会话级的那一条从那段会话的订阅上出去。
   * 活物那一个 promise 可能已经因为别的原因在收尾：这里只管把这一片递过去，不参与它的结局 ——
   * 通知写不写得进订阅，与那一段会话叫不叫醒得起来是两件事。
   */
  private emit(row: NoticeRow): void {
    // 两档「没有」都不上流：这一格不出现，或者（旧版那种写法）是 `null`
    const sessionId = row.sessionId;
    if (sessionId === undefined || sessionId === null) return;
    const live = this.app.sessions.get(sessionId);
    if (live === undefined) return;
    void live.then(
      (session) => session.emitUpdate({ sessionUpdate: "_notice", notice: row }),
      () => undefined,
    );
  }
}
