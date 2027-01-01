import { z } from "zod";

import { AgentNS, Message } from "@ai-zen/agents-core";
import type { Tool, ToolDeclaration } from "@ai-zen/agents-core";

export const TOOLS_CHANGED_SOURCE_LABEL = "tools changed";

const toolDeclarationSchema = z.object({
  name: z.string(),
  description: z.string(),
  parameters: z.record(z.string(), z.unknown()),
});

export const sessionToolsSchema = z.object({
  sent: z.array(toolDeclarationSchema),
  told: z.array(toolDeclarationSchema),
});

export type SessionTools = z.infer<typeof sessionToolsSchema>;

export function toolsRecordOf(tools: readonly Tool[]): ToolDeclaration[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}

export type ToolChangeMode = "refresh" | "hint";

export interface ToolsDiff {
  readonly added: readonly ToolDeclaration[];

  readonly replaced: readonly ToolDeclaration[];

  readonly removed: readonly string[];
}

export function diffTools(
  told: readonly ToolDeclaration[],
  live: readonly ToolDeclaration[],
): ToolsDiff | undefined {
  const toldByName = new Map(told.map((tool) => [tool.name, tool]));
  const liveByName = new Map(live.map((tool) => [tool.name, tool]));
  const added = live.filter((tool) => !toldByName.has(tool.name));
  const replaced = live.filter((tool) => {
    const before = toldByName.get(tool.name);
    return before !== undefined && JSON.stringify(before) !== JSON.stringify(tool);
  });
  const removed = told.filter((tool) => !liveByName.has(tool.name)).map((tool) => tool.name);
  if (added.length === 0 && replaced.length === 0 && removed.length === 0) return undefined;
  return { added, replaced, removed };
}

export function toolsChangedMessage(diff: ToolsDiff): AgentNS.Message {
  const payload = JSON.stringify({
    added: diff.added,
    replaced: diff.replaced,
    removed: diff.removed,
  });
  return new Message({
    role: AgentNS.Role.User,
    content: [
      "Tools changed. The tools field of this request is stale on purpose: it stays as it was when this session started.",
      'You may call any name listed in "added" or "replaced" directly, even though it is not in that field.',
      payload,
    ].join("\n"),

    status: AgentNS.MessageStatus.Completed,
    hidden: true,
    source: { kind: "system", label: TOOLS_CHANGED_SOURCE_LABEL },
  });
}
