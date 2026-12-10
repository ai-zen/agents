import { Agent } from "@ai-zen/agents-core";
import type { Model } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import type { SessionRow } from "./records.js";

/**
 * 一段会话的活物：身份加它身上那个 agent。
 * 这里会出什么错：行每次现取，谁想让会话出现在某处却只把行递过去，那一处就永远看不到 agent 的
 * 状态与正在拼的那条消息。
 */
export type SessionDeps = Pick<App, "sessions">;

export class Session {
  /** 唤醒时造一次，之后一直是同一个：会话还没结束，它手里的历史与订阅都指着它 */
  readonly agent: Agent;

  constructor(
    private readonly app: SessionDeps,
    readonly id: string,
    model: Model,
  ) {
    this.agent = new Agent({ model, lifetime: "resident" });
  }

  /** 行每次现取，不存第二份 */
  row(): SessionRow | undefined {
    return this.app.sessions.row(this.id);
  }
}
