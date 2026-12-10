import { Agent, AgentError, newMessageId } from "@ai-zen/agents-core";
import type { AgentNS, Model } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { HostError } from "../shared/hostError.js";
import type { InboxEntry } from "../store/Store.js";
import type { SessionRow } from "./records.js";

/**
 * 一段会话的活物：身份、它身上那个 agent，以及把 agent 一条一条跑下去的那一趟外循环。
 * 消息与队列的账由它写：它同时握着 agent（真身）与 store（账）。
 * 这里会出什么错：行每次现取，谁想让会话出现在某处却只把行递过去，那一处就永远看不到 agent 的
 * 状态与正在拼的那条消息。
 */
export type SessionDeps = Pick<App, "sessions" | "store">;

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
    // 取件那一拍队列里已经少了一条，库里那一行跟着删：账与队列说的是同一件事
    this.agent.onTake((messageId) => {
      this.store.inbox.delete(messageId);
    });
    // 回话那条在定稿那一拍整条落库：此刻正文不再变，此后再写都是同一份
    this.agent.onMessage((message, phase) => {
      if (message.role !== "assistant" || phase !== "finished") return;
      this.store.messages.upsert(this.id, message);
    });
    void this.pump();
  }

  private get store() {
    return this.app.store;
  }

  /** 行每次现取，不存第二份 */
  row(): SessionRow | undefined {
    return this.app.sessions.row(this.id);
  }

  /**
   * 投递一句话：交回那条用户消息的 id，插入先于返回。
   * 幂等键先看队列账（那几条而已），再看消息账：取件会把 inbox 那一行删掉，而键要说的是「这一句
   * 还在」，所以它跟着消息那一行活到最后。
   * 这里会出什么错：只在队列里记一把键，同一条消息重投就多出一条用户消息、端点再为它跑一轮；
   * 或者键记在一张不随消息删的表里，消息删了重投还交回一个已经不存在的 id。
   */
  push(input: { text: string; idempotencyKey?: string }): { messageId: string } {
    const key = input.idempotencyKey;
    if (key !== undefined) {
      const seen = this.keyed(key);
      if (seen !== undefined) {
        if (!isThatSentence(seen.content, input.text)) {
          throw new HostError(
            "invalid-params",
            "idempotency-key-mismatch",
            `Cannot deliver to session "${this.id}": idempotency key "${key}" already carries a different sentence`,
            { entity: "session", sessionId: this.id, field: "idempotencyKey" },
          );
        }
        return { messageId: seen.id };
      }
    }

    const messageId = newMessageId();
    this.agent.push(input.text, messageId);
    // 刚投进去的那一句此刻在历史末尾：库里那一行写的就是它，不另造一份形状
    const message = this.agent.messages.at(-1);
    if (message === undefined || message.id !== messageId) {
      throw new AgentError(
        "message-missing",
        `Cannot record message "${messageId}": the agent did not keep it`,
      );
    }
    const entry: InboxEntry = {
      id: messageId,
      content: message.content,
      createdAt: message.createdAt,
      ...(key === undefined ? {} : { key }),
    };
    this.store.inbox.insert(this.id, entry);
    this.store.messages.upsert(this.id, key === undefined ? message : { ...message, key });
    return { messageId };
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

  /** 这一把键已经收下的那一句：队列里的先看，取走之后的靠消息那一行 */
  private keyed(key: string): { id: string; content: AgentNS.ContentBlock[] } | undefined {
    for (const entry of this.store.inbox.listBySession(this.id)) {
      if (entry.key === key) return entry;
    }
    return this.store.messages.byKey(this.id, key);
  }
}

/** 这条消息的正文是不是那一句话：一块文本，逐字相等 */
function isThatSentence(content: readonly AgentNS.ContentBlock[], text: string): boolean {
  if (content.length !== 1) return false;
  const [block] = content;
  return block.type === "text" && block.text === text;
}
