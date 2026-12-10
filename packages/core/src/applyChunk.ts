import type { AgentNS } from "./AgentNS.js";

/**
 * 一片增量拼进整条消息，就地改并交回同一个对象。
 * 这里会出什么错：换一个新对象交回去，已经握住这条消息的引用（订阅方、事件载荷、界面上的那一份）
 * 会一直看着不再更新的旧对象；正文按覆盖而不是追加，流到一半时前面的字就没了。
 */
export function applyChunk(message: AgentNS.Message, delta: AgentNS.Delta): AgentNS.Message {
  const block = delta.content;
  if (block !== undefined) {
    const last = message.content.at(-1);
    if (block.type === "text" && last?.type === "text") {
      last.text += block.text;
    } else {
      // 存进去的是拷贝：片里那个块已经交到订阅方手上，之后几片往历史这一块上追加时，
      // 早先交出去的那一片会跟着一起变长
      message.content.push({ ...block });
    }
  }
  if (delta.role !== undefined) message.role = delta.role;
  if (delta.finish_reason !== undefined) message.finish_reason = delta.finish_reason;
  if (delta.usage !== undefined) message.usage = delta.usage;
  return message;
}
