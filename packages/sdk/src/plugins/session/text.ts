import type { AgentNS } from "@ai-zen/agents-core";

import { blocksOf } from "./updates.js";

export function textOfContent(content: AgentNS.MessageContent | undefined, separator = ""): string {
  const texts: string[] = [];
  for (const block of blocksOf(content)) {
    if (block.type === "text") texts.push(block.text);
  }
  return texts.join(separator);
}
