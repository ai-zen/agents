import type { Agent, AgentHooks } from "@ai-zen/agents-core";

import type { Translator } from "../../app/translator/index.js";
import { lastPromptTokens } from "../session/usage.js";

export function blockedSentence(t: Translator, used: number, guard: number): string {
  return t(
    "本次请求未发送：输入使用了 {used} tokens，超过防护阈值 {guard}。请更换模型、交接本会话或清空历史后重试。",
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
