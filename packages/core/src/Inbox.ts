import { AgentNS } from "./AgentNS.js";
import { Message, generateMessageId } from "./Message.js";

export function inboxEntryMessage(entry: AgentNS.InboxEntry): AgentNS.Message | undefined {
  if (entry.content === undefined) return undefined;

  return new Message({
    id: entry.message_id ?? generateMessageId(),
    created_at: entry.created_at,
    role: AgentNS.Role.User,
    status: AgentNS.MessageStatus.Completed,
    source: entry.source,
    content: entry.content,
  });
}
