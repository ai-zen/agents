import { AgentNS } from "./AgentNS.js";

export type AbortedToolRoundStrategy = "drop" | "fill";

export const DEFAULT_ABORTED_TOOL_ROUND_REASON = "用户中断了会话";

function isToolResult(m: AgentNS.Message): boolean {
  return m.role === AgentNS.Role.Tool || m.role === AgentNS.Role.Function;
}

function isIncluded(m: AgentNS.Message): boolean {
  return (m.status == undefined || m.status === AgentNS.MessageStatus.Completed) && !m.omit;
}

function keyOfCall(id: string | undefined, name: string | undefined): string {
  return id != null ? `id:${id}` : `fn:${name ?? ""}`;
}

function keyOfResult(m: AgentNS.Message): string {
  return m.tool_call_id != null ? `id:${m.tool_call_id}` : `fn:${m.name ?? ""}`;
}

export function reconcileAbortedToolRounds(
  messages: AgentNS.Message[],
  strategy: AbortedToolRoundStrategy = "fill",
  reason: string = DEFAULT_ABORTED_TOOL_ROUND_REASON,
): AgentNS.Message[] {
  const doomed = new Set<AgentNS.Message>();

  for (let i = 0; i < messages.length; i++) {
    const assistant = messages[i]!;
    if (assistant.role !== AgentNS.Role.Assistant) continue;

    const toolCalls = assistant.tool_calls ?? [];
    const hasFunctionCall = assistant.function_call != null;
    if (toolCalls.length === 0 && !hasFunctionCall) continue;

    const results: AgentNS.Message[] = [];
    let j = i + 1;
    while (j < messages.length && isToolResult(messages[j]!)) {
      results.push(messages[j]!);
      j++;
    }

    const calls = toolCalls.length
      ? toolCalls.map((tc) => ({ id: tc.id, name: tc.function?.name }))
      : [{ id: undefined, name: assistant.function_call?.name }];

    const resultByKey = new Map<string, AgentNS.Message>();
    for (const r of results) {
      const k = keyOfResult(r);
      if (!resultByKey.has(k)) resultByKey.set(k, r);
    }

    const present = calls
      .map((c) => resultByKey.get(keyOfCall(c.id, c.name)) ?? null)
      .filter((m): m is AgentNS.Message => m !== null);

    const aborted =
      assistant.status === AgentNS.MessageStatus.Aborted ||
      present.some((r) => r.status === AgentNS.MessageStatus.Aborted);
    if (!aborted) continue;

    const assistantIncluded = isIncluded(assistant);
    const anyResultIncluded = present.some(isIncluded);
    const allResultsIncluded = present.length === calls.length && present.every(isIncluded);

    const inconsistent =
      (assistantIncluded && !allResultsIncluded) || (!assistantIncluded && anyResultIncluded);
    if (!inconsistent) continue;

    if (strategy === "drop") {
      doomed.add(assistant);
      for (const r of present) doomed.add(r);
      continue;
    }

    assistant.omit = false;
    assistant.status = AgentNS.MessageStatus.Completed;

    for (const r of present) {
      r.omit = false;
      if (r.status !== AgentNS.MessageStatus.Completed) {
        r.status = AgentNS.MessageStatus.Completed;
        if (r.content == null || r.content === "") r.content = reason;
      }
    }
  }

  if (doomed.size === 0) return [];

  const removed = messages.filter((m) => doomed.has(m));

  for (let i = messages.length - 1; i >= 0; i--) {
    if (doomed.has(messages[i]!)) messages.splice(i, 1);
  }
  return removed;
}
