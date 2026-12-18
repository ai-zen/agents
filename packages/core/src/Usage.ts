import { AgentNS } from "./AgentNS.js";

/**
 * Token 用量工具，全部是纯函数。
 *
 * 一条消息可归因的 token 用量是 `message.usage`：本条消息自身那次 API 响应的用量（assistant 消息）。
 * 求和走 `sumUsage()`。
 */

export const ZERO_USAGE: AgentNS.Usage = {
  prompt_tokens: 0,
  completion_tokens: 0,
  total_tokens: 0,
};

/** 可缺的细分项：两边都没有就不写这一格（「这家不说」与「这次是零」不是一回事） */
const OPTIONAL_USAGE_KEYS = ["cached_tokens", "cache_write_tokens", "reasoning_tokens"] as const;

/** 逐字段相加，返回新对象，不改动入参 */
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

/**
 * 求和一组消息可归因的 token 用量：逐条把 `usage`（自身那次响应）加起来。
 */
export function sumUsage(messages: readonly AgentNS.Message[]): AgentNS.Usage {
  let acc = { ...ZERO_USAGE };
  for (const message of messages) {
    if (message.usage) acc = addUsage(acc, message.usage);
  }
  return acc;
}
