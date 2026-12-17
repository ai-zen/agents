/** 一段历史里「最近一条 assistant 说了什么」：两条来路共用这一套规则。 */
import type { AgentNS } from "@ai-zen/agents-core";

import { blocksOf } from "./updates.js";

/**
 * 摘要最多这么多个字符（含末尾那个省略号之前的部分）。300 是产品口径：够答案里的第一句
 * 被读出来，又不会让「看一眼对方说了什么」变成一次上下文搬运。
 */
export const EXCERPT_CHARS = 300;

/**
 * 最近一条 assistant 消息的正文摘要（截到 {@link EXCERPT_CHARS} 字，超出以 `…` 收尾；
 * 它还没说过话就是 `null`）。
 *
 * 纯工具调用与纯图片的那几条跳过：它们没有「说了什么」可言 —— 跳过的判据是「取不出正文段」，
 * 不是「角色不是 assistant」，于是「调用了一次工具就再没说话」的会话交回的是它上一次说的话，
 * 而不是一句空话。
 *
 * 一份实现、两个调用点（{@link lastAssistantExcerpt} 的注释里说了为什么）：
 * - 有活物时读 `agent.messages`（那一段最全，工具结果也在里面）；
 * - 没有活物时读 `store.sessionMessages.listBySession(id)`（宿主重启之后行与历史还在库里）。
 * 两处各写一遍的话，截断长度与跳过规则迟早会漂，同一个问题在两段会话上得到两种答案。
 */
export function lastAssistantExcerpt(messages: readonly AgentNS.Message[]): string | null {
  const answer = lastAssistantAnswer(messages);
  if (answer === null) return null;
  return answer.text.length > EXCERPT_CHARS
    ? `${answer.text.slice(0, EXCERPT_CHARS)}…`
    : answer.text;
}

/**
 * 最近一条 assistant 消息的正文与它的 id（`null` 表示它还没说过话）。
 *
 * 与 {@link lastAssistantExcerpt} 只差两处：不截断（这条要整段投给创建它的那段会话，截断等于替
 * 它改口），并且要 id —— 那一次投递按 id 判「这条回答报过没有」（`Sessions.reportAnswer`）：两次
 * 回答内容相同时正文一模一样，按正文判会把第二句话吞掉。
 */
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

/**
 * 一段内容里的文字部分；取不出文字（纯图片、纯文件、空串、没有正文）就是 `undefined`。
 * 收窄走 `blocksOf`：那是全仓唯一一处「把任何形状的正文收成块」的实现在，不另写一份筛法。
 */
function plainTextOf(content: AgentNS.MessageContent | undefined): string | undefined {
  const text = blocksOf(content)
    .filter((block): block is AgentNS.TextContentSection => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  return text.trim() === "" ? undefined : text;
}
