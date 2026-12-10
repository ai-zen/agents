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
  tool_calls?: AgentNS.ToolCall[];
  tool_call_id?: string;
  finish_reason?: string;
  usage?: AgentNS.Usage;

  constructor(init: {
    /** 交上来就用它当 id：投递口拿到外面给的 id 时，要的是「这条消息就是那一条」 */
    id?: string;
    /**
     * 交上来就用它当时刻：一条投递的那条消息要与队列那一行、账上那一行同一个时刻，
     * 而在三处各造一次就会差几毫秒。
     */
    createdAt?: number;
    role: AgentNS.Role;
    content: AgentNS.ContentBlock[];
    tool_calls?: AgentNS.ToolCall[];
    tool_call_id?: string;
    finish_reason?: string;
    usage?: AgentNS.Usage;
  }) {
    this.id = init.id ?? newMessageId();
    this.createdAt = init.createdAt ?? Date.now();
    this.role = init.role;
    this.content = init.content;
    // 缺的格不落成 undefined 键：这条消息要进 JSON 时，多出来的空格会跟着出网
    if (init.tool_calls !== undefined) this.tool_calls = init.tool_calls;
    if (init.tool_call_id !== undefined) this.tool_call_id = init.tool_call_id;
    if (init.finish_reason !== undefined) this.finish_reason = init.finish_reason;
    if (init.usage !== undefined) this.usage = init.usage;
  }
}
