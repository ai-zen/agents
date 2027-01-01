import type { AgentNS } from "@ai-zen/agents-core";

import type { AcpContentBlock } from "./dialect.js";
import { recordOf } from "./record.js";
import { SessionScoped } from "./scoped.js";

export type AcpToolStatus = "pending" | "in_progress" | "completed" | "failed" | "cancelled";

const RANK: Readonly<Record<AcpToolStatus, number>> = {
  pending: 0,
  in_progress: 1,
  completed: 2,
  failed: 2,
  cancelled: 2,
};

export interface AcpToolContent {
  readonly type: "content";
  readonly content: AcpContentBlock;
}

export interface AcpToolCallUpdate {
  readonly sessionUpdate: "tool_call_update";
  readonly toolCallId: string;
  readonly name?: string;
  readonly status: AcpToolStatus;

  readonly content?: readonly AcpToolContent[];
}

export type MessageBlocksOf = (message: AgentNS.Message) => Promise<AcpContentBlock[]>;

export async function acpToolCallUpdatesOf(
  update: unknown,
  blocksOf: MessageBlocksOf,
): Promise<AcpToolCallUpdate[]> {
  const record = recordOf(update);
  if (record === undefined || record["sessionUpdate"] !== "agent_message") return [];
  const message = recordOf(record["message"]);
  if (message === undefined) return [];

  const calls = message["tool_calls"];
  if (Array.isArray(calls) && calls.length > 0) {
    return calls.flatMap((one) => requestedOf(one));
  }

  return await answeredOf(message as Record<string, unknown>, blocksOf);
}

function requestedOf(one: unknown): AcpToolCallUpdate[] {
  const record = recordOf(one);
  if (record === undefined) return [];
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

function nameOf(record: Record<string, unknown>): string | undefined {
  const fn = recordOf(record["function"]);
  if (fn !== undefined) {
    const inner = fn["name"];
    if (typeof inner === "string" && inner !== "") return inner;
  }
  const own = record["name"];
  return typeof own === "string" && own !== "" ? own : undefined;
}

function toolStatusOf(status: unknown): AcpToolStatus {
  if (status === "completed") return "completed";
  if (status === "error") return "failed";
  if (status === "abort") return "cancelled";
  return "in_progress";
}

export class ToolCallStates extends SessionScoped<Map<string, AcpToolStatus>> {
  advance(session_id: string, toolCallId: string, status: AcpToolStatus): boolean {
    const calls = this.get(session_id) ?? new Map<string, AcpToolStatus>();
    const seen = calls.get(toolCallId);
    if (seen !== undefined && RANK[status] <= RANK[seen]) return false;
    calls.set(toolCallId, status);
    this.set(session_id, calls);
    return true;
  }
}
