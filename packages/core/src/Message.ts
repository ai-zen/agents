import { randomUUID } from "node:crypto";

import type { AgentNS } from "./AgentNS.js";

/**
 * 消息 id 与 agentId 出于同一条来源：全局唯一，跨进程也不撞。
 * 这里会出什么错：两处各自造 id（一处随机、一处按序号），合并存储时才会发现，而那时两条不同的
 * 消息已经归到了同一个键上。
 */
export function newMessageId(): string {
  return randomUUID();
}

/** 一条消息。`id` 与 `createdAt` 由构造时填，其余照传 */
export class Message implements AgentNS.Message {
  readonly id: string;
  readonly createdAt: number;
  role: AgentNS.Role;
  content: AgentNS.ContentBlock[];
  finish_reason?: string;
  usage?: AgentNS.Usage;

  constructor(init: {
    role: AgentNS.Role;
    content: AgentNS.ContentBlock[];
    finish_reason?: string;
    usage?: AgentNS.Usage;
  }) {
    this.id = newMessageId();
    this.createdAt = Date.now();
    this.role = init.role;
    this.content = init.content;
    // 缺的格不落成 undefined 键：这条消息要进 JSON 时，多出来的空格会跟着出网
    if (init.finish_reason !== undefined) this.finish_reason = init.finish_reason;
    if (init.usage !== undefined) this.usage = init.usage;
  }
}
