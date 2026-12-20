import { AgentNS } from "./AgentNS.js";

export type AbortedMessageStrategy = "drop" | "keep";

function hasText(value: string | undefined | null): boolean {
  return typeof value === "string" && value.trim() !== "";
}

function hasContent(m: AgentNS.Message): boolean {
  const content = m.content;
  if (typeof content === "string") return hasText(content);
  if (Array.isArray(content)) return content.length > 0;
  return false;
}

function hasToolCalls(m: AgentNS.Message): boolean {
  return (m.tool_calls?.length ?? 0) > 0 || m.function_call != null;
}

export function keepsAbortedAnswer(
  message: AgentNS.Message,
  strategy: AbortedMessageStrategy,
): boolean {
  if (message.role !== AgentNS.Role.Assistant) return false;
  if (hasToolCalls(message)) return false;
  if (message.omit === true) return false;
  if (strategy === "drop") return false;
  return hasContent(message) || hasText(message.reasoning?.text);
}

export function reconcileAbortedMessages(
  messages: AgentNS.Message[],
  strategy: AbortedMessageStrategy = "drop",
): AgentNS.Message[] {
  const doomed = new Set<AgentNS.Message>();

  for (const m of messages) {
    if (m.role !== AgentNS.Role.Assistant) continue;
    if (m.status !== AgentNS.MessageStatus.Aborted) continue;

    if (hasToolCalls(m)) continue;

    if (m.omit) continue;

    if (strategy === "keep") {
      if (!hasContent(m) && !hasText(m.reasoning?.text)) continue;

      m.status = AgentNS.MessageStatus.Completed;
      continue;
    }

    doomed.add(m);
  }

  if (doomed.size === 0) return [];

  const removed = messages.filter((m) => doomed.has(m));
  for (let i = messages.length - 1; i >= 0; i--) {
    if (doomed.has(messages[i]!)) messages.splice(i, 1);
  }
  return removed;
}
