import { AgentNS } from "./AgentNS.js";
import { Message, generateMessageId } from "./Message.js";

export function inboxEntryContent(entry: AgentNS.InboxEntryWithContent): AgentNS.MessageContent {
  if (entry.source.kind === "user") return entry.content;

  const note = `// 这条消息来自 ${entry.source.label} 自动推送（${new Date(entry.created_at).toISOString()}）\n\n`;
  if (!Array.isArray(entry.content)) return `${note}${entry.content}`;

  const noteSection: AgentNS.TextContentSection = { type: "text", text: note };
  return [noteSection, ...entry.content];
}

export function inboxEntryMessage(entry: AgentNS.InboxEntry): AgentNS.Message | undefined {
  if (entry.content === undefined) return undefined;

  return new Message({
    id: entry.message_id ?? generateMessageId(),
    role: AgentNS.Role.User,
    status: AgentNS.MessageStatus.Completed,
    source: entry.source,
    content: inboxEntryContent(entry),
  });
}
