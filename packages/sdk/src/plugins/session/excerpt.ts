import type { AgentNS } from "@ai-zen/agents-core";

import { textOfContent } from "./text.js";

export const EXCERPT_CHARS = 300;

export function lastAssistantExcerpt(messages: readonly AgentNS.Message[]): string | null {
  const answer = lastAssistantAnswer(messages);
  if (answer === null) return null;
  return answer.text.length > EXCERPT_CHARS
    ? `${answer.text.slice(0, EXCERPT_CHARS)}…`
    : answer.text;
}

export function lastAssistantAnswer(
  messages: readonly AgentNS.Message[],
): { readonly id: string; readonly text: string } | null {
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    if (message === undefined || message.role !== "assistant") continue;
    const text = plainTextOf(message.content);
    if (text === undefined) continue;
    return { id: message.id, text };
  }
  return null;
}

function plainTextOf(content: AgentNS.MessageContent | undefined): string | undefined {
  const text = textOfContent(content, "\n");
  return text.trim() === "" ? undefined : text;
}
