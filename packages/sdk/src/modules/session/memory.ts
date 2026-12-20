import { readFileSync } from "node:fs";

import { AgentNS, Message } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import type { Log } from "../../app/ports.js";

export const MEMORY_SOURCE_LABEL = "记忆";

export const MEMORY_MAX_CHARS = 4096;

export function memoryMessage(file: string, log: Log): AgentNS.Message {
  return new Message({
    role: AgentNS.Role.System,
    content: noteText(file, readText(file, log)),
    status: AgentNS.MessageStatus.Completed,
    hidden: true,
    source: { kind: "system", label: MEMORY_SOURCE_LABEL },
  });
}

function noteText(file: string, text: string): string {
  const usage = [
    `Your memory across sessions lives in the memory file ${file}.`,
    "You can edit that file at any time, and you can create more .md files next to it and reference them from that file. A change takes effect in sessions created afterwards, not in this one.",
  ];
  if (text === "") return usage.join("\n");
  const shown =
    text.length > MEMORY_MAX_CHARS
      ? `The content below is truncated: the file is ${text.length} characters long, so only its first ${MEMORY_MAX_CHARS} characters are shown. Shorten the file to have the rest read in full.\n\n${text.slice(0, MEMORY_MAX_CHARS)}`
      : text;
  return [...usage, shown].join("\n\n");
}

function readText(file: string, log: Log): string {
  try {
    return readFileSync(file, "utf-8");
  } catch (cause) {

    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") {
      log.warn(`Cannot read the memory file "${file}": ${describe(cause)}`);
    }
    return "";
  }
}
