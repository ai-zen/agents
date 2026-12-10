import type { App } from "../app/App.js";
import type { SessionRow } from "./records.js";

/**
 * 一段会话的活物：身份加它身上那个 agent。
 * 这里会出什么错：agent 可以缺席（今天全仓还没有一处装配它），拿不到 agent 的那条路径必须自己处理，不许拿行顶替。
 */
export type SessionDeps = Pick<App, "sessions">;

export class Session {
  constructor(
    private readonly app: SessionDeps,
    readonly id: string,
  ) {}

  /** 行每次现取，不存第二份 */
  row(): SessionRow | undefined {
    return this.app.sessions.row(this.id);
  }
}
