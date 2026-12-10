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
  if (delta.tool_calls !== undefined) applyToolCalls(message, delta.tool_calls);
  if (delta.role !== undefined) message.role = delta.role;
  if (delta.finish_reason !== undefined) message.finish_reason = delta.finish_reason;
  if (delta.usage !== undefined) message.usage = delta.usage;
  return message;
}

/**
 * 工具调用的分片按 `index` 归位：一片里可以带多个调用（并行调用就是这么发的）。
 * 只看 `[0]` 会把同片里其余调用整条丢掉 —— 模型说要调三把工具，这里只拼出一把。
 * 这里会出什么错：把 `arguments` 按覆盖写，流到一半时前面的参数就没了，`JSON.parse` 当场失败，
 * 而端点那一侧一直是正常的。
 */
function applyToolCalls(message: AgentNS.Message, pieces: readonly AgentNS.ToolCall[]): void {
  const calls = message.tool_calls ?? (message.tool_calls = []);
  for (const piece of pieces) {
    // 缺 `index` 的片当成一段新调用的开头：宁可按调用计错，也不把它的参数拼到别人身上
    const index = piece.index ?? calls.length;
    const current =
      calls[index] ?? (calls[index] = { index, function: { name: "", arguments: "" } });
    if (piece.id !== undefined) current.id = piece.id;
    if (piece.type !== undefined) current.type = piece.type;
    const name = piece.function?.name;
    if (name !== undefined && name !== "") current.function = { ...current.function, name };
    const argument = piece.function?.arguments;
    if (argument !== undefined) {
      const accumulated = current.function?.arguments ?? "";
      // 两种厂商行为都要认：有的把「到目前为止的整串」重发，有的只发新增那一段
      const joined = argument.startsWith(accumulated) ? argument : accumulated + argument;
      current.function = { ...current.function, arguments: joined };
    }
  }
}
