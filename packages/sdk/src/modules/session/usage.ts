/** 用量只有一个读法：从历史里最近一条带用量的回答上取。 */
import type { AgentNS } from "@ai-zen/agents-core";

/**
 * 上一次回答的输入用量（`prompt_tokens`）：从这条历史倒着找最近一条带 `usage` 的 assistant。
 *
 * 量的是「这一次请求将要带上去的输入有多大」，不是这段记忆有多长、也不是百分比 —— 每一轮请求都
 * 重发完整历史，上一次回答回来的那个数就是这件事唯一现成的读数。
 * 这里会出什么错：另存一份计数或快照，它与消息上的 `usage` 迟早对不上，而那两份都自称是同一个
 * 数；或者把几轮加在一起，那是「这段一共花了多少」，与「这一次带上去多少」不是一件事。
 *
 * 没有可依的那一次（第一条请求之前、或者端点一条用量都没给过）交回 `undefined`：那是「数不出来」，
 * 不是 0 —— 0 会让护栏读成「输入是空的」。
 */
export function lastPromptTokens(messages: readonly AgentNS.Message[]): number | undefined {
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    if (message === undefined || message.role !== "assistant") continue;
    const promptTokens = message.usage?.prompt_tokens;
    if (typeof promptTokens === "number") return promptTokens;
  }
  return undefined;
}
