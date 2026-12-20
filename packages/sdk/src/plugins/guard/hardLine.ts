import type { AgentHooks } from "@ai-zen/agents-core";

import type { Translator } from "../../modules/translator/index.js";
import { lastPromptTokens } from "../../modules/session/usage.js";

export function blockedSentence(t: Translator, used: number, guard: number): string {
  return t(
    "本次请求未发送：输入使用了 {used} tokens，超过防护阈值 {guard}。请更换模型、交接本会话或清空历史后重试。",
    { used, guard },
  );
}

export function hardLineOf(guard: number, t: Translator): AgentHooks {
  return {
    onInnerLoopStart: ({ agent }) => {
      const used = lastPromptTokens(agent.messages);
      if (used === undefined || used < guard) return undefined;
      return blockedSentence(t, used, guard);
    },
  };
}
