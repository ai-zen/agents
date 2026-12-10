import { AgentError, newMessageId } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { HostError } from "../shared/hostError.js";
import type { SessionRow } from "./records.js";
import { Session } from "./Session.js";

/**
 * 会话那一对表：行永远在，活物有 agent 才有。
 *
 * 这里会出什么错：唤醒要一个模型，而宿主可以没有模型（端点没配）；那一处不报错而是造一个空
 * 执行体，失败会推迟到第一次投递，句子就从「没有模型」变成「连接被拒」。
 */
export type SessionsDeps = Pick<App, "store" | "model">;

export class Sessions {
  private readonly live = new Map<string, Promise<Session>>();

  constructor(private readonly app: SessionsDeps) {}

  /** 行永远在；id 认不出来时给 undefined */
  row(id: string): SessionRow | undefined {
    return this.app.store.sessions.get(id);
  }

  /** 置顶优先，再按最后一次动过的时刻倒序；不给 `workspaceId` 就是全仓 */
  list(workspaceId?: string): SessionRow[] {
    return workspaceId === undefined
      ? this.app.store.sessions.list()
      : this.app.store.sessions.listByWorkspace(workspaceId);
  }

  /** 活物可能不在 */
  get(id: string): Promise<Session> | undefined {
    return this.live.get(id);
  }

  /**
   * 把这一条从活物表里清掉：之后 `get` 拿不到，`wake` 会照着行与账重新造一个。
   * 只由活物自己拆自己的那一趟（`Session.kill`）调用，行与历史一律不动。
   * 这里会出什么错：顺手把行也删了，那一段的历史与队列账跟着成了查不到的孤儿；
   * 或者不删而只叫停，`get` 还会交回一个已经没有谁在跑它的活物。
   */
  forget(id: string): void {
    this.live.delete(id);
  }

  /**
   * 建一行并落库。名字取当前时刻的 ISO 串：用户还没给它起名，这一格要有个能读的占位。
   * 这里会出什么错：`updatedAt` 不给成 `createdAt`，列表的倒序会把这行排到别处去。
   */
  create(input: { workspaceId: string }): SessionRow {
    const at = Date.now();
    const row: SessionRow = {
      id: newMessageId(),
      workspaceId: input.workspaceId,
      name: new Date(at).toISOString(),
      nameSource: "default",
      pinned: false,
      agentId: newMessageId(),
      modelId: null,
      thinkingLevel: null,
      lineage: null,
      createdAt: at,
      updatedAt: at,
      ext: {},
    };
    this.app.store.sessions.put(row);
    return row;
  }

  /**
   * 唤醒：live 表只由这一处写；同一段会话两次唤醒拿到的是同一个 promise。
   * 行不在就认不出来：给一段不存在的会话造执行体，投递会成功、订阅会空转，客户端因此以为它还在。
   * 模型是唤醒的必需品：没有它就在这一处停下来，不把失败推到第一次投递。
   * 造出执行体之后把这段会话装回内存（历史整段、还没被取走的那几条排队）：库在那之前是它唯一的
   * 一份，装完就不再是 —— 重启之后打开还是上次的样子，靠的就是这一步。
   */
  wake(id: string): Promise<Session> {
    if (this.row(id) === undefined) {
      throw new HostError(
        "not-found",
        "session-missing",
        `Cannot wake session "${id}": no such session row`,
        { entity: "session", sessionId: id },
      );
    }

    const existing = this.live.get(id);
    if (existing !== undefined) return existing;

    const model = this.app.model;
    if (model === undefined) {
      throw new AgentError("model-missing", `Cannot wake session "${id}": the host has no model`);
    }

    const session = new Session({ sessions: this, store: this.app.store }, id, model);
    // 装填在造出执行体之后、登记进 live 之前：别处还拿不到这一段，装到一半的状态不会被谁看见
    session.restore();
    const created = Promise.resolve(session);
    this.live.set(id, created);
    return created;
  }
}
