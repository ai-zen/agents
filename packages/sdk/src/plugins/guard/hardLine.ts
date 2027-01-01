import type { Agent, AgentHooks } from "@ai-zen/agents-core";

import type { Translator } from "../../app/translator/index.js";
import { lastPromptTokens } from "../session/usage.js";

export function blockedSentence(t: Translator, used: number, guard: number): string {
  return t(
    "This request was not sent: the input used {used} tokens, exceeding the guard threshold of {guard}. Switch models, hand off this session, or clear the history, then try again.",
    { used, guard },
  );
}

export function reachedGuard(agent: Agent, guard: number): number | undefined {
  const used = lastPromptTokens(agent.messages);
  if (used === undefined || used < guard) return undefined;
  return used;
}

export function guardVerdictOf(agent: Agent, guard: number, t: Translator): string | undefined {
  const used = reachedGuard(agent, guard);
  return used === undefined ? undefined : blockedSentence(t, used, guard);
}

export function hardLineOf(guard: number, t: Translator): AgentHooks {
  return {
    onInnerLoopStart: ({ agent }) => guardVerdictOf(agent, guard, t),
  };
}
