/**
 * 一条投递怎么变成记忆里的那条消息：这是唯一的一处。
 *
 * 队列那一行记的是「谁在什么时候说了什么」，落到历史里时别人推的那些要多一行注释 ——
 * 谁推的、什么时候推的。写进正文而不是只存在消息身上：那一行对模型与用户都看得见，
 * 而消息上的 `source` 是给程序读的。
 * 时间也写进这一行：外部通知可能是很久以前发生的（排队、重试、别的会话遗留的结果），
 * 模型拿到它要能判断时效；时间取投递那一刻的 `createdAt`，不另算一份。
 */
import type { AgentNS } from "./AgentNS.js";
import { newMessageId } from "./Message.js";
import { Message } from "./Message.js";

/** 来源注释那一行；用户自己说的没有这一行 */
export function inboxNote(source: AgentNS.InboxSource, createdAt: number): string | undefined {
  if (source.kind === "user") return undefined;
  return `// 这条消息来自 ${source.label} 自动推送（${new Date(createdAt).toISOString()}）`;
}

/**
 * 一条投递落地成那条用户消息。
 * 注释是一段独立的文本块摆在最前面，原内容一段不动地留在后面：拼成一个字符串会把图片块整段丢掉，
 * 模型看到的就成了「一条只有注释的消息」。
 */
export function inboxMessage(entry: AgentNS.InboxEntry): AgentNS.Message {
  const note = entry.source === undefined ? undefined : inboxNote(entry.source, entry.createdAt);
  const content =
    note === undefined
      ? [...entry.content]
      : [{ type: "text" as const, text: `${note}\n\n` }, ...entry.content];
  return new Message({
    id: entry.messageId,
    createdAt: entry.createdAt,
    role: "user",
    content,
  });
}

/**
 * 一句话造一条投递：id 与时刻在这里补齐，投递方只给正文、档位与来源。
 * 两处要投一句话的地方（会话域、一次性执行体）共用这一份，id 与 `createdAt` 因此不会各补各的。
 */
export function textEntry(input: {
  readonly text: string;
  readonly priority?: AgentNS.InboxPriority;
  readonly source?: AgentNS.InboxSource;
}): AgentNS.InboxEntry {
  const id = newMessageId();
  return {
    id,
    messageId: id,
    priority: input.priority ?? "high",
    ...(input.source === undefined ? {} : { source: input.source }),
    content: [{ type: "text", text: input.text }],
    createdAt: Date.now(),
  };
}
