import { AgentNS } from "./AgentNS.js";
import { Message } from "./Message.js";

export type AbortedStrategy = "drop" | "keep";

export const DEFAULT_ABORTED_REASON = "the user interrupted the session";

export function isSendable(message: AgentNS.Message): boolean {
  if (message.omit === true) return false;
  switch (message.status) {
    case undefined:
    case AgentNS.MessageStatus.Completed:
    case AgentNS.MessageStatus.Aborted:
      return true;
    case AgentNS.MessageStatus.Error:
      return message.role === AgentNS.Role.Tool || message.role === AgentNS.Role.Function;
    default:
      return false;
  }
}

export function isSendableCall(call: AgentNS.ToolCall): boolean {
  return (
    call.type === "function" &&
    typeof call.id === "string" &&
    call.id !== "" &&
    typeof call.function?.name === "string" &&
    call.function.name !== ""
  );
}

export function hasContent(message: AgentNS.Message): boolean {
  const content = message.content;
  if (typeof content === "string") return content.trim() !== "";
  if (Array.isArray(content)) return content.length > 0;
  return false;
}

interface CallKey {
  readonly id: string | undefined;
  readonly name: string | undefined;
}

function isToolResult(m: AgentNS.Message): boolean {
  return m.role === AgentNS.Role.Tool || m.role === AgentNS.Role.Function;
}

function hasText(value: string | undefined | null): boolean {
  return typeof value === "string" && value.trim() !== "";
}

function isJson(text: string | undefined): boolean {
  if (text === undefined) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function repairArguments(calls: readonly AgentNS.ToolCall[] | undefined): void {
  for (const call of calls ?? []) {
    if (call.function === undefined || isJson(call.function.arguments)) continue;
    // 流式吐参数时被中断的调用，arguments 是半截 JSON：原样发出去会被端点 400 拒掉
    call.function.arguments = "{}";
  }
}

export function toolCallsOf(m: AgentNS.Message): CallKey[] {
  const toolCalls = (m.tool_calls ?? []).filter(isSendableCall);
  if (toolCalls.length > 0)
    return toolCalls.map((call) => ({ id: call.id, name: call.function?.name }));
  const legacy = m.function_call;
  return legacy !== undefined && hasText(legacy.name) ? [{ id: undefined, name: legacy.name }] : [];
}

export function callKeyOf(call: CallKey): string {
  return call.id != null ? `id:${call.id}` : `fn:${call.name ?? ""}`;
}

export function resultKeyOf(m: AgentNS.Message): string {
  return m.tool_call_id != null ? `id:${m.tool_call_id}` : `fn:${m.name ?? ""}`;
}

function owedToolCalls(message: AgentNS.Message): CallKey[] {
  if (message.role !== AgentNS.Role.Assistant || message.omit === true) return [];
  return toolCallsOf(message);
}

export function owesToolResults(message: AgentNS.Message): boolean {
  return owedToolCalls(message).length > 0;
}

export function madeResult(
  call: CallKey,
  reason: string,
  id?: string,
  created_at?: number,
): AgentNS.Message {
  const common = {
    id,
    created_at,
    name: call.name,
    content: reason,
    status: AgentNS.MessageStatus.Aborted,
  };
  if (call.id !== undefined) {
    return new Message({ ...common, role: AgentNS.Role.Tool, tool_call_id: call.id });
  }
  return new Message({ ...common, role: AgentNS.Role.Function });
}

export function keepsAbortedAnswer(message: AgentNS.Message, strategy: AbortedStrategy): boolean {
  if (message.role !== AgentNS.Role.Assistant) return false;
  if (strategy === "drop") return false;
  if (message.omit === true) return false;
  if (hasContent(message) || hasText(message.reasoning?.text)) return true;
  return toolCallsOf(message).length > 0;
}

export function reconcileAborted(
  messages: AgentNS.Message[],
  strategy: AbortedStrategy = "keep",
  reason: string = DEFAULT_ABORTED_REASON,
): AgentNS.Message[] {
  const doomed = new Set<AgentNS.Message>();

  for (let i = 0; i < messages.length; i++) {
    const assistant = messages[i]!;
    if (assistant.role !== AgentNS.Role.Assistant) continue;
    if (assistant.omit === true) continue;

    repairArguments(assistant.tool_calls);
    if (assistant.tool_calls !== undefined) {
      const sendable = assistant.tool_calls.filter(isSendableCall);
      assistant.tool_calls = sendable.length === 0 ? undefined : sendable;
    }

    const results: AgentNS.Message[] = [];
    let j = i + 1;
    while (j < messages.length && isToolResult(messages[j]!)) results.push(messages[j++]!);

    const calls = toolCallsOf(assistant);
    const resultByKey = new Map<string, AgentNS.Message>();
    for (const result of results) {
      const key = resultKeyOf(result);
      if (!resultByKey.has(key)) resultByKey.set(key, result);
    }
    const pairs = new Set<AgentNS.Message>();
    for (const call of calls) {
      const result = resultByKey.get(callKeyOf(call));
      if (result !== undefined) pairs.add(result);
    }
    for (const result of results) {
      if (!pairs.has(result)) doomed.add(result);
    }

    const interrupted =
      assistant.status === AgentNS.MessageStatus.Aborted ||
      results.some(
        (result) => pairs.has(result) && result.status === AgentNS.MessageStatus.Aborted,
      );

    if (interrupted && strategy === "drop") {
      doomed.add(assistant);
      for (const result of results) doomed.add(result);
      continue;
    }

    if (calls.length === 0) {
      if (
        assistant.status === AgentNS.MessageStatus.Aborted &&
        !hasContent(assistant) &&
        !hasText(assistant.reasoning?.text)
      ) {
        doomed.add(assistant);
      }
      continue;
    }

    const added: AgentNS.Message[] = [];
    for (const call of calls) {
      const result = resultByKey.get(callKeyOf(call));
      if (result === undefined) {
        added.push(madeResult(call, reason));
        continue;
      }
      if (
        result.status === AgentNS.MessageStatus.Pending ||
        result.status === AgentNS.MessageStatus.Writing
      ) {
        result.status = AgentNS.MessageStatus.Aborted;
      }
      if (result.status === AgentNS.MessageStatus.Aborted && !hasContent(result)) {
        result.content = reason;
      }
    }

    if (added.length > 0) messages.splice(j, 0, ...added);
  }

  if (doomed.size === 0) return [];

  const removed = messages.filter((m) => doomed.has(m));

  for (let i = messages.length - 1; i >= 0; i--) {
    if (doomed.has(messages[i]!)) messages.splice(i, 1);
  }
  return removed;
}
