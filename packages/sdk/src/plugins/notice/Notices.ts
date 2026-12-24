import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import type { NoticeLevel, NoticeRow } from "./records.js";

export type NoticeDeps = Pick<
  App,
  "store" | "sessions" | "translator" | "events" | "clock" | "ids"
>;

export interface NewNotice {
  readonly level: NoticeLevel;
  readonly code: string;
  readonly message: string;
  readonly durationMs: number | null;
  readonly sessionId?: string;
}

export class Notices {
  private cachedT: Translator | undefined;

  constructor(private readonly app: NoticeDeps) {}

  get t(): Translator {
    return (this.cachedT ??= this.app.translator.t);
  }

  push(input: NewNotice): NoticeRow {
    const row: NoticeRow = {
      id: this.app.ids.next(),
      level: input.level,
      code: input.code,
      message: input.message,
      durationMs: input.durationMs,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      createdAt: this.app.clock.now(),
    };
    this.app.store.notices.put(row);
    this.emit(row);

    this.app.events.emit({
      name: "notice.changed",
      noticeId: row.id,
      level: row.level,
      code: row.code,
      sessionId: row.sessionId ?? null,
    });
    return row;
  }

  list(sessionId?: string): NoticeRow[] {
    return sessionId === undefined
      ? this.app.store.notices.list()
      : this.app.store.notices.listBySession(sessionId);
  }

  clear(sessionId?: string): number {
    const cleared =
      sessionId === undefined
        ? this.app.store.notices.clear()
        : this.app.store.notices.clearBySession(sessionId);

    this.app.events.emit({ name: "notice.cleared", sessionId: sessionId ?? null });
    return cleared;
  }

  clearOne(id: string): NoticeRow | undefined {
    const row = this.app.store.notices.get(id);
    if (row === undefined) return undefined;
    this.app.store.notices.delete(id);

    this.app.events.emit({
      name: "notice.cleared",
      sessionId: row.sessionId ?? null,
      noticeId: id,
    });
    return row;
  }

  private emit(row: NoticeRow): void {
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
