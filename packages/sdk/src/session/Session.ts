import { Agent } from "@ai-zen/agents-core";
import type { Model } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import type { SessionRow } from "./records.js";

/**
 * 一段会话的活物：身份、它身上那个 agent，以及把 agent 一条一条跑下去的那一趟外循环。
 * 这里会出什么错：行每次现取，谁想让会话出现在某处却只把行递过去，那一处就永远看不到 agent 的
 * 状态与正在拼的那条消息。
 */
export type SessionDeps = Pick<App, "sessions">;

export class Session {
  /** 唤醒时造一次，之后一直是同一个：会话还没结束，它手里的历史与订阅都指着它 */
  readonly agent: Agent;

  private readonly turnListeners = new Set<(failure: unknown) => void>();
  private readonly closeListeners = new Set<() => void>();

  constructor(
    private readonly app: SessionDeps,
    readonly id: string,
    model: Model,
  ) {
    this.agent = new Agent({ model, lifetime: "resident" });
    void this.pump();
  }

  /** 行每次现取，不存第二份 */
  row(): SessionRow | undefined {
    return this.app.sessions.row(this.id);
  }

  /**
   * 一条排队条目跑完了：正常收工给 undefined，抛错给那个错误。交回的函数把这一处订阅摘掉。
   * 这里会出什么错：不报这一个事实，订阅方只能在状态变化里猜轮与轮的分界，而两条排队条目
   * 连着跑时中间根本没有一次状态变化。
   */
  onTurnEnded(listener: (failure: unknown) => void): () => void {
    this.turnListeners.add(listener);
    return () => {
      this.turnListeners.delete(listener);
    };
  }

  /** 活物没了：挂在它上面的流到这里收尾。交回的函数把这一处订阅摘掉 */
  onClosed(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  /**
   * 外循环：一条一条跑到队列空，然后等下一件投递 —— 跑空了也不收工，这一趟要活到会话结束。
   * 这里会出什么错：一条抛错就退出循环，这一段会话从此不再取件，下一句话投得进去却永远没人跑。
   */
  private async pump(): Promise<void> {
    for (;;) {
      let failure: unknown;
      try {
        if (!(await this.agent.step())) break;
      } catch (cause) {
        failure = cause;
      }
      for (const listener of this.turnListeners) listener(failure);
    }
    for (const listener of this.closeListeners) listener();
  }
}
