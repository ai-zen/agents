import { AgentNS, Message } from "@ai-zen/agents-core";

import type { Log } from "../../app/ports.js";
import { canonicalSourceLabel } from "../../app/legacyLabels.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

export const PROMPT_SOURCE_LABEL = "agent definition";

export function promptMessages(
  value: unknown,
  log: Log,
  t: Translator = passThrough,
): AgentNS.Message[] {
  if (!Array.isArray(value)) return [];
  const messages: AgentNS.Message[] = [];
  for (const raw of value) {
    const message = promptMessage(raw, log, t);
    if (message !== undefined) messages.push(message);
  }
  return messages;
}

function promptMessage(raw: unknown, log: Log, t: Translator): AgentNS.Message | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    log.warn(t("Cannot read a message of the agent definition: it is not an object; skipped"));
    return undefined;
  }
  const document = raw as Record<string, unknown>;
  const role = document["role"];
  if (
    role !== "system" &&
    role !== "user" &&
    role !== "assistant" &&
    role !== "tool" &&
    role !== "function"
  ) {
    log.warn(
      t("Cannot read a message of the agent definition: its role is {role}; skipped", {
        role: JSON.stringify(role),
      }),
    );
    return undefined;
  }
  return new Message({
    ...(document as unknown as Partial<AgentNS.Message>),
    role: role as AgentNS.Role,
    status: AgentNS.MessageStatus.Completed,
    source: { kind: "system", label: PROMPT_SOURCE_LABEL },
  });
}

export function promptCopyOf(row: AgentNS.Message): AgentNS.Message {
  return new Message({
    role: row.role,
    content: row.content,
    name: row.name,
    hidden: row.hidden,
    omit: row.omit,
    status: row.status ?? AgentNS.MessageStatus.Completed,
    source: { kind: "system", label: PROMPT_SOURCE_LABEL },
  });
}

export function isPromptRow(row: { readonly source?: AgentNS.MessageSource }): boolean {
  return (
    row.source?.kind === "system" && canonicalSourceLabel(row.source.label) === PROMPT_SOURCE_LABEL
  );
}

export function promptHeadCountOf(
  messages: readonly { readonly source?: AgentNS.MessageSource }[],
): number {
  let count = 0;
  while (count < messages.length && isPromptRow(messages[count]!)) count += 1;
  return count;
}
