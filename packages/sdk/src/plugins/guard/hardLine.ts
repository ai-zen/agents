import type { AgentHooks } from "@ai-zen/agents-core";

import type { Translator } from "../../modules/translator/index.js";
import { lastPromptTokens } from "../../modules/session/usage.js";

export function blockedSentence(t: Translator, used: number, guard: number): string {
  return t(
    "这一次请求没有发出去：输入用了 {used} tokens，超过了防护阈值 {guard}。换模型、把这个会话交接出去或者清掉历史之后可以接着试。",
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
