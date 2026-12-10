import type { App } from "../app/App.js";
import type { SessionRow } from "./records.js";
import { Session } from "./Session.js";

/**
 * 会话那一对表：行永远在，活物有 agent 才有。
 *
 * 这里会出什么错：wake() 造出来的活物今天没有 agent（内核还没搬），
 * 它只能用来读行；拿它去跑一轮之前必须先装配。
 */
export type SessionsDeps = Pick<App, "store">;

export class Sessions {
  private readonly live = new Map<string, Promise<Session>>();

  constructor(private readonly app: SessionsDeps) {}

  /** 行永远在；id 认不出来时给 undefined */
  row(id: string): SessionRow | undefined {
    return this.app.store.sessions.get(id);
  }

  /** 置顶优先，再按最后一次动过的时刻倒序 */
  listByWorkspace(workspaceId: string): SessionRow[] {
    return this.app.store.sessions.listByWorkspace(workspaceId);
  }

  /** 活物可能不在 */
  get(id: string): Promise<Session> | undefined {
    return this.live.get(id);
  }

  /** 唤醒：live 表只由这一处写；同一段会话两次唤醒拿到的是同一个 promise */
  wake(id: string): Promise<Session> {
    const existing = this.live.get(id);
    if (existing !== undefined) return existing;
    const created = Promise.resolve(new Session({ sessions: this }, id));
    this.live.set(id, created);
    return created;
  }
}
