import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { AgentNS, Message } from "@ai-zen/agents-core";
import { discoverSubAgents } from "./discover.js";
import { recordingLog, messagesAt } from "../../../test-support/log.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentDefinition } from "../../../types/index.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ai-zen-discovery-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeAgentFile(id: string, functionName: string, description = "") {
  const agent: AgentDefinition = {
    tokenThresholds: { handoff: 400_000, guard: 800_000 },
    id,
    name: id,
    messages: [Message.System("You are helpful.")],
    function: {
      name: functionName,
      description,
      parameters: { type: "object", properties: {}, required: [] },
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(agent, null, 2));
}

describe("discoverSubAgents", () => {
  it("空目录返回空数组", async () => {
    await expect(discoverSubAgents([dir])).resolves.toEqual([]);
  });

  it("发现所有 SubAgent（返回完整 AgentDefinition）", async () => {
    writeAgentFile("agent-a", "sub_agent_default", "General helper");
    writeAgentFile("agent-b", "code-reviewer", "Code review");

    const result = await discoverSubAgents([dir]);
    expect(result).toHaveLength(2);
    expect(result.map((a) => a.function!.name)).toEqual(["sub_agent_default", "code-reviewer"]);
    // 应包含完整定义
    expect(result[0].messages).toBeDefined();
    expect(result[0].function!.description).toBe("General helper");
  });

  it("跳过无 function 字段的普通 Agent", async () => {
    writeAgentFile("agent-a", "sub_agent_default");
    const plain: AgentDefinition = {
      tokenThresholds: { handoff: 400_000, guard: 800_000 },
      id: "plain-agent",
      name: "普通 Agent",
      messages: [Message.System("Hi")],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(join(dir, "plain-agent.json"), JSON.stringify(plain, null, 2));

    const result = await discoverSubAgents([dir]);
    expect(result).toHaveLength(1);
    expect(result[0].function!.name).toBe("sub_agent_default");
  });

  it("跳过解析失败的 JSON，但要报一句（不默默跳过）", async () => {
    const log = recordingLog();
    writeAgentFile("good", "helper");
    writeFileSync(join(dir, "bad.json"), "{ not json }");

    const result = await discoverSubAgents([dir], { logger: log.logger });
    expect(result).toHaveLength(1);
    expect(result[0].function!.name).toBe("helper");
    // 与 skills / mcp / usertools 三条发现路径一致：坏文件跳过，但留一行 warn
    const warns = messagesAt(log.records, "warn");
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("bad.json");
  });

  it("目录不存在时返回空数组", async () => {
    await expect(discoverSubAgents([join(dir, "nonexistent")])).resolves.toEqual([]);
  });

  it("多路径扫描：合并所有路径的 SubAgent", async () => {
    const dir2 = mkdtempSync(join(tmpdir(), "ai-zen-discovery2-"));
    try {
      writeAgentFile("agent-a", "sub_agent_default");
      const agentB: AgentDefinition = {
        tokenThresholds: { handoff: 400_000, guard: 800_000 },
        id: "agent-b",
        name: "agent-b",
        messages: [Message.System("Hi")],
        function: {
          name: "code-reviewer",
          description: "代码审查",
          parameters: { type: "object", properties: {}, required: [] },
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      writeFileSync(join(dir2, "agent-b.json"), JSON.stringify(agentB, null, 2));

      const result = await discoverSubAgents([dir, dir2]);
      expect(result).toHaveLength(2);
      expect(result.map((a) => a.function!.name)).toEqual(["sub_agent_default", "code-reviewer"]);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it("多路径：同名 function.name 靠前路径优先（先到先得）", async () => {
    const dir2 = mkdtempSync(join(tmpdir(), "ai-zen-discovery2-"));
    try {
      writeAgentFile("agent-a", "shared_func", "From dir1 (higher priority)");
      const agentB: AgentDefinition = {
        tokenThresholds: { handoff: 400_000, guard: 800_000 },
        id: "agent-b",
        name: "agent-b",
        messages: [Message.System("Hi")],
        function: {
          name: "shared_func",
          description: "From dir2 (lower priority)",
          parameters: { type: "object", properties: {}, required: [] },
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      writeFileSync(join(dir2, "agent-b.json"), JSON.stringify(agentB, null, 2));

      const result = await discoverSubAgents([dir, dir2]);
      expect(result).toHaveLength(1);
      expect(result[0].function!.name).toBe("shared_func");
      // dir 在前（高优先级），应优先
      expect(result[0].function!.description).toBe("From dir1 (higher priority)");
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });
});
