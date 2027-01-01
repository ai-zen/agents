import { AgentNS, Message } from "@ai-zen/agents-core";
import type { ChatRequest } from "@ai-zen/agents-core";
import { describe, expect, it } from "vitest";

import { passThrough } from "../../app/translator/index.js";
import { irRequestOf } from "./ir.js";

async function contentFor(label: string): Promise<unknown> {
  const request: ChatRequest = {
    params: {},
    messages: [
      new Message({
        role: AgentNS.Role.System,
        content: "正文",
        status: AgentNS.MessageStatus.Completed,
        hidden: true,
        source: { kind: "system", label },
      }),
    ],
    tools: [],
  };
  const ir = await irRequestOf(request, {
    declaration: { input: ["text"], tools: false },
    t: passThrough,
  });
  return ir.messages[0]?.content;
}

describe("source label 注入模型请求", () => {
  it("旧会话的中文标签认回现在的英文标签", async () => {
    expect(await contentFor("记忆")).toContain("pushed automatically by memory");
    expect(await contentFor("定时任务")).toContain("pushed automatically by scheduled task");
  });

  it("现在的英文标签原样带出", async () => {
    expect(await contentFor("memory")).toContain("pushed automatically by memory");
  });
});
