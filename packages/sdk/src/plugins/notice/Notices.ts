import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import type { NoticeLevel, NoticeRow } from "./records.js";

export type NoticeDeps = Pick<
  App,
  "store" | "sessions" | "translator" | "events" | "clock" | "ids" | "log"
>;

export interface NewNotice {
  readonly level: NoticeLevel;
  readonly code: string;
  readonly message: string;
  readonly duration_ms: number | null;
  readonly session_id?: string;
}

export class Notices {
  private cachedT: Translator | undefined;

  constructor(private readonly app: NoticeDeps) {}

  get t(): Translator {
    return (this.cachedT ??= this.app.translator.t);
  }

  async push(input: NewNotice): Promise<NoticeRow> {
    const row: NoticeRow = {
      id: this.app.ids.next(),
      level: input.level,
      code: input.code,
      message: input.message,
      duration_ms: input.duration_ms,
      ...(input.session_id === undefined ? {} : { session_id: input.session_id }),
      created_at: this.app.clock.now(),
    };
    await this.app.store.notices.put(row);
    this.emit(row);

    this.app.events.emit({
      name: "notice.changed",
      noticeId: row.id,
      level: row.level,
      code: row.code,
      session_id: row.session_id ?? null,
    });
    return row;
  }

  async list(session_id?: string): Promise<NoticeRow[]> {
    return session_id === undefined
      ? await this.app.store.notices.list()
      : await this.app.store.notices.listBySession(session_id);
  }

  async clear(session_id?: string): Promise<number> {
    const cleared =
      session_id === undefined
        ? await this.app.store.notices.clear()
        : await this.app.store.notices.clearBySession(session_id);

    this.app.events.emit({ name: "notice.cleared", session_id: session_id ?? null });
    return cleared;
  }

  async clearOne(id: string): Promise<NoticeRow | undefined> {
    const row = await this.app.store.notices.get(id);
    if (row === undefined) return undefined;
    await this.app.store.notices.delete(id);

    this.app.events.emit({
      name: "notice.cleared",
      session_id: row.session_id ?? null,
      noticeId: id,
    });
    return row;
  }

  private emit(row: NoticeRow): void {
    const session_id = row.session_id;
    if (session_id === undefined || session_id === null) return;
    const live = this.app.sessions.get(session_id);
    if (live === undefined) return;
    void (async () => {
      const session = await this.app.sessions.liveIfAssembled(session_id, live, "它的通知无法送达");
      if (session === undefined) return;
      try {
        session.emitUpdate({ sessionUpdate: "_notice", notice: row });
      } catch (cause) {
        this.app.log.warn(
          this.app.translator.t("无法向会话「{session_id}」推送通知：{why}", {
            session_id,
            why: describe(cause),
          }),
        );
      }
    })();
  }
}
