import type { AgentNS } from "@ai-zen/agents-core";

export function lastPromptTokens(messages: readonly AgentNS.Message[]): number | undefined {
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    if (message === undefined || message.role !== "assistant") continue;
    const promptTokens = message.usage?.prompt_tokens;
    if (typeof promptTokens === "number") return promptTokens;
  }
  return undefined;
}
