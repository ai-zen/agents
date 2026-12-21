import type { App } from "../../app/App.js";
import type { Translator } from "../translator/index.js";
import type { NoticeLevel, NoticeRow } from "./records.js";

export type NoticeDeps = Pick<App, "store" | "sessions" | "translator" | "clock" | "ids">;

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
    return row;
  }

  list(sessionId?: string): NoticeRow[] {
    return sessionId === undefined
      ? this.app.store.notices.list()
      : this.app.store.notices.listBySession(sessionId);
  }

  clear(sessionId?: string): void {
    if (sessionId === undefined) this.app.store.notices.clear();
    else this.app.store.notices.clearBySession(sessionId);
  }

  clearOne(id: string): NoticeRow | undefined {
    const row = this.app.store.notices.get(id);
    if (row === undefined) return undefined;
    this.app.store.notices.delete(id);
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
