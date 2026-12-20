import { AgentNS } from "./AgentNS.js";

export const ZERO_USAGE: AgentNS.Usage = {
  prompt_tokens: 0,
  completion_tokens: 0,
  total_tokens: 0,
};

const OPTIONAL_USAGE_KEYS = ["cached_tokens", "cache_write_tokens", "reasoning_tokens"] as const;

export function addUsage(a: AgentNS.Usage, b: AgentNS.Usage): AgentNS.Usage {
  const sum: AgentNS.Usage = {
    prompt_tokens: a.prompt_tokens + b.prompt_tokens,
    completion_tokens: a.completion_tokens + b.completion_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
  };

  for (const key of OPTIONAL_USAGE_KEYS) {
    if (a[key] === undefined && b[key] === undefined) continue;
    sum[key] = (a[key] ?? 0) + (b[key] ?? 0);
  }

  return sum;
}

export function sumUsage(messages: readonly AgentNS.Message[]): AgentNS.Usage {
  let acc = { ...ZERO_USAGE };
  for (const message of messages) {
    if (message.usage) acc = addUsage(acc, message.usage);
  }
  return acc;
}
