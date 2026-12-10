import { AgentError } from "./AgentError.js";
import type { AgentNS } from "./AgentNS.js";
import { Message } from "./Message.js";
import { applyChunk } from "./applyChunk.js";
import type { ChatRequest, Model } from "./Model.js";

export interface AgentDeps {
  readonly model: Model;
  /** 缺省 one-shot */
  readonly lifetime?: AgentNS.AgentLifetime;
}

/**
 * 执行体：外循环取件，一次请求把回来的增量一面交给订阅方、一面拼进一条 assistant 消息。
 *
 * 队列在内存里；投递不唤醒也不等它跑，什么时候跑由 `runOnce` 决定。
 */
export class Agent {
  private readonly model: Model;
  private readonly lifetime: AgentNS.AgentLifetime;
  private readonly inbox: string[] = [];
  private readonly history: AgentNS.Message[] = [];
  private readonly listeners = new Set<(delta: AgentNS.Delta) => void>();
  private stateValue: AgentNS.AgentState = "idle";
  private closed = false;
  /** 空队列时等着下一件投递的那一处；投递、关门都从这一格叫醒它 */
  private arrival: (() => void) | undefined;

  constructor(deps: AgentDeps) {
    this.model = deps.model;
    this.lifetime = deps.lifetime ?? "one-shot";
  }

  get state(): AgentNS.AgentState {
    return this.stateValue;
  }

  get messages(): readonly AgentNS.Message[] {
    return this.history;
  }

  /** 投递就返回 */
  push(text: string): void {
    if (this.closed) {
      throw new AgentError("agent-closed", "Cannot accept input: the agent is closed");
    }
    this.inbox.push(text);
    this.stateValue = "pending";
    this.wakeArrival();
  }

  /**
   * 跑空队列：等来第一件、一件一件跑，队列空了收工。
   * 第一件要等，是因为投递与订阅是线上两条独立的过程，谁先到不由这里决定 —— 订阅先到时队列
   * 还是空的，直接收工会让随后那句话没人取。
   */
  async runOnce(): Promise<readonly AgentNS.Message[]> {
    try {
      let text = await this.take();
      while (text !== undefined) {
        await this.runTurn(text);
        if (this.inbox.length === 0) break;
        text = await this.take();
      }
    } finally {
      if (this.lifetime === "one-shot") this.closed = true;
      this.stateValue = this.inbox.length > 0 ? "pending" : "idle";
    }
    return this.history;
  }

  /** 每片增量交给订阅方；交回的那个函数把这一处订阅摘掉 */
  onDelta(listener: (delta: AgentNS.Delta) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private wakeArrival(): void {
    const notify = this.arrival;
    this.arrival = undefined;
    notify?.();
  }

  private async take(): Promise<string | undefined> {
    for (;;) {
      const text = this.inbox.shift();
      if (text !== undefined) return text;
      if (this.closed) return undefined;
      await new Promise<void>((resolve) => {
        this.arrival = resolve;
        // 挂上等待之后再查一次：投递落在上一轮检查与这一行之间时，它叫醒的那个人还不存在
        if (this.inbox.length > 0 || this.closed) this.wakeArrival();
      });
    }
  }

  private async runTurn(text: string): Promise<void> {
    this.history.push(new Message({ role: "user", content: text }));
    // 请求体拿的是此刻的整段历史：回话那条消息随后才进 history，它不该出现在这次请求里
    const request: ChatRequest = { messages: [...this.history], tools: [] };
    const reply = new Message({ role: "assistant", content: "" });
    this.history.push(reply);
    this.stateValue = "working";

    for await (const delta of this.model.run(request)) {
      // 订阅方先拿到这一片原件，再有人把它拼进消息：反过来，订阅方看到的是拼过之后的拷贝，
      // 与 `applyChunk` 的规则脱钩
      for (const listener of this.listeners) listener(delta);
      applyChunk(reply, delta);
    }
  }
}
