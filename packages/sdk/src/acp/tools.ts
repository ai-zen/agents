/**
 * 工具调用那几片：从一条整消息上折出 ACP 的 `tool_call_update`，以及每一（会话，调用）最后发出去的
 * 那一档状态。
 *
 * 事实来源只有内核那两格，都在 `agent_message` 整条帧里（`session/updates.ts` 那一份 wire 一个字节
 * 不动）：assistant 消息上的 `tool_calls[]`（每项 `{ id, function: { name, arguments } }`），以及
 * `role: "tool"` 那条消息（`tool_call_id` ＋ `name` ＋ `content` ＋ `status`）。`toolCallId` 就是内核
 * 那个 `id` / `tool_call_id` —— 不另造 id、不做映射表：两头各认一个 id 的话，同一件事就有了两个名字，
 * 而它们迟早对不上。
 *
 * 只发 `toolCallId` / `name` / `status` / `content` 这四格。`title` 要一张人话命名表、`kind` 要一张
 * 分类表，两样都是第二个事实来源；`rawInput` 是流式半截 JSON，半截发出去是错话。
 *
 * 这里会出什么错：状态那一格是 patch 语义的 upsert（省掉的格保持原值），而整条消息会被反复 upsert
 * —— 同一份事实重放一次 `pending` 会把已经跑完的调用退回未完成（协议原文：Agents do not move a tool
 * call back to `pending` once it has another status）。那一档由 {@link ToolCallStates} 拦着。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import type { AcpContentBlock } from "./dialect.js";

/** 走得到的那五档（ACP 还有 `paused` 那一档：内核没有「跑了一半停下来等着」的状态，这一层不发它） */
export type AcpToolStatus = "pending" | "in_progress" | "completed" | "failed" | "cancelled";

/**
 * 状态的前进序：只有往前才发。
 *
 * 三个收尾档同一序：它们互不相通（一次调用只会收成其中一种），谁先到谁算收尾，之后来的同档重放与
 * 另一档都不再发。
 */
const RANK: Readonly<Record<AcpToolStatus, number>> = {
  pending: 0,
  in_progress: 1,
  completed: 2,
  failed: 2,
  cancelled: 2,
};

/** 一块工具交回的内容：ACP 的 `ToolCallContent` 里 `content` 那一支（正文块走同一条折算） */
export interface AcpToolContent {
  readonly type: "content";
  readonly content: AcpContentBlock;
}

/** 一片 `tool_call_update`：patch 语义的 upsert，省掉的格在对端保持原值 */
export interface AcpToolCallUpdate {
  readonly sessionUpdate: "tool_call_update";
  readonly toolCallId: string;
  readonly name?: string;
  readonly status: AcpToolStatus;
  /** 只有收尾那一档带：中间那几帧正文还没齐 */
  readonly content?: readonly AcpToolContent[];
}

/**
 * 一条消息的正文折成 ACP 的正文块：由 `dialect.ts` 那边交进来。
 *
 * 为什么是注入：这一层不自己折正文 —— 图在那里折成真正的 `ImageContent`（字节现取），再写一份就是
 * 第二个折法，两个折法迟早在某一种块上分家。
 */
export type MessageBlocksOf = (message: AgentNS.Message) => Promise<AcpContentBlock[]>;

/**
 * 这一条更新能折出哪几片工具调用（还没过 {@link ToolCallStates} 那一关）：一帧出几片、什么次序，
 * 在这一处定，就是 `tool_calls` 那个数组的次序。
 *
 * 两个事实来源各看一半：消息上有 `tool_calls` 就是那几项（参数还在流 → `pending`），`role: "tool"`
 * 的消息就是它自己那一次调用（派出来了 → `in_progress`；收成哪一档看 `status`）。
 * `_subagent` 那几片里也有消息，那些属于那次委派的分栏、不进主列表，这里不折。
 */
export async function acpToolCallUpdatesOf(
  update: unknown,
  blocksOf: MessageBlocksOf,
): Promise<AcpToolCallUpdate[]> {
  if (typeof update !== "object" || update === null) return [];
  const record = update as Record<string, unknown>;
  if (record["sessionUpdate"] !== "agent_message") return [];
  const message = record["message"];
  if (typeof message !== "object" || message === null) return [];

  const calls = (message as { tool_calls?: unknown }).tool_calls;
  if (Array.isArray(calls) && calls.length > 0) {
    return calls.flatMap((one) => requestedOf(one));
  }

  return await answeredOf(message as Record<string, unknown>, blocksOf);
}

/**
 * assistant 那边的一个调用：`{ id, function: { name } }`。参数还在流，所以状态是 `pending`；
 * 没有可用的 `id` 的那一项不折（`toolCallId` 是这一片唯一必填的格，编一个出来对不上任何一次调用）。
 */
function requestedOf(one: unknown): AcpToolCallUpdate[] {
  if (typeof one !== "object" || one === null) return [];
  const record = one as Record<string, unknown>;
  const toolCallId = record["id"];
  if (typeof toolCallId !== "string" || toolCallId === "") return [];
  const name = nameOf(record);
  return [
    {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "pending",
      ...(name === undefined ? {} : { name }),
    },
  ];
}

/**
 * `role: "tool"` 那条消息：它自己那一次调用的字数与状态。
 *
 * 收尾（`completed` / `failed` / `cancelled`）那一档带上正文 —— 工具交回的东西在 `content` 上，
 * 一句话或一组内容块两种形状都交给 `blocksOf` 折（与消息正文同一条路）。
 */
async function answeredOf(
  message: Record<string, unknown>,
  blocksOf: MessageBlocksOf,
): Promise<AcpToolCallUpdate[]> {
  if (message["role"] !== "tool") return [];
  const toolCallId = message["tool_call_id"];
  if (typeof toolCallId !== "string" || toolCallId === "") return [];
  const status = toolStatusOf(message["status"]);
  const name = nameOf(message);
  const call: AcpToolCallUpdate = {
    sessionUpdate: "tool_call_update",
    toolCallId,
    status,
    ...(name === undefined ? {} : { name }),
  };
  if (RANK[status] < RANK["completed"]) return [call];

  const blocks = await blocksOf(message as unknown as AgentNS.Message);
  if (blocks.length === 0) return [call];
  return [{ ...call, content: blocks.map((block) => ({ type: "content", content: block })) }];
}

/**
 * 这块的 `name`：assistant 那一侧在 `function.name` 上，工具消息那一侧在消息自己的 `name` 上。
 * 没有可用的名字就不带这一格（patch 语义：省掉它，对端保持原值）。
 */
function nameOf(record: Record<string, unknown>): string | undefined {
  const fn = record["function"];
  if (typeof fn === "object" && fn !== null) {
    const inner = (fn as { name?: unknown }).name;
    if (typeof inner === "string" && inner !== "") return inner;
  }
  const own = record["name"];
  return typeof own === "string" && own !== "" ? own : undefined;
}

/**
 * 内核那条工具消息的状态折成 ACP 那几档：`completed` / `error` / `abort` 各是一档；其余
 * （`pending`，或者还没写上去）是 `in_progress` —— 这条消息在历史里就是内核已经把它派出来了
 *（`Agent.ts` 先建好那条 `Pending` 的消息再并行跑）。
 */
function toolStatusOf(status: unknown): AcpToolStatus {
  if (status === "completed") return "completed";
  if (status === "error") return "failed";
  if (status === "abort") return "cancelled";
  return "in_progress";
}

/**
 * 这一条连接上每一个工具调用最后发出去的那一档状态，按（会话，toolCallId）。
 *
 * 为什么要记：`tool_call_update` 是 patch 语义的 upsert，而整条消息会被反复 upsert（`tool_calls`
 * 那几格每次变都发一次整条）。不记的话，同一份事实重放一次 `pending` 就把已经跑完的调用退回未处理，
 * 而这一侧一句日志都不打。
 *
 * 一段会话收场就忘（`forget`）：那一段的更新流收场之后，这条连接上不会再收到它的片，留着的账没有
 * 用处。这也是这一格的内存上界 —— 只有还挂着的会话才有账。
 */
export class ToolCallStates {
  private readonly sent = new Map<string, Map<string, AcpToolStatus>>();

  /**
   * 这一档要不要发出去：前进（或第一次见这个调用）就记下并交回 `true`，同档重放与倒退交回 `false`。
   * 于是收尾那一档只发一次，`content` 也就只跟着它带一次。
   */
  advance(sessionId: string, toolCallId: string, status: AcpToolStatus): boolean {
    const calls = this.sent.get(sessionId) ?? new Map<string, AcpToolStatus>();
    const seen = calls.get(toolCallId);
    if (seen !== undefined && RANK[status] <= RANK[seen]) return false;
    calls.set(toolCallId, status);
    this.sent.set(sessionId, calls);
    return true;
  }

  /** 这一段收场了（流没了、退了订、会话被关）：它名下那几笔账一起清掉 */
  forget(sessionId: string): void {
    this.sent.delete(sessionId);
  }

  /** 这一条连接关了（对端走了、stdin 结束了）：所有会话一起清掉 */
  clear(): void {
    this.sent.clear();
  }
}
