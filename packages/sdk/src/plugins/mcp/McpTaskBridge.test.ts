import { afterEach, describe, expect, it } from "vitest";

import type { Client } from "@modelcontextprotocol/client";

import { stdioServer, testbed, writeServers, type McpTestbed } from "../../../test/bed.js";
import { mcpFilePath } from "./discover.js";
import { McpTaskBridge, taskPreferenceOf } from "./McpTaskBridge.js";
import type { Log } from "../../app/ports.js";
import type { McpConnectable } from "./records.js";

const NAME = "legacy";

const quiet: Log = { info: () => undefined, warn: () => undefined, error: () => undefined };

const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

async function connected(): Promise<{
  bed: McpTestbed;
  client: Client;
  config: McpConnectable;
}> {
  const bed = await testbed("agents-mcp-tasks-");
  beds.push(bed);
  await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
    [NAME]: stdioServer("official-legacy-elicit-server.mjs", "mcp-tasks"),
  });
  const [config] = await bed.mcp.config.servers(bed.cwd);
  if (config === undefined) throw new Error("盘上那条记录没有读出来");
  await bed.mcp.connections.connect(bed.cwd, config);
  const client = bed.mcp.connections.clientOf(bed.cwd, NAME);
  if (client === undefined) throw new Error("连上了却没有 client");
  return { bed, client, config };
}

describe("McpTaskBridge 在 2025-11-25 那一档握手下", () => {
  it("协议那一代是 legacy（握手停在 2025-11-25），任务那一档因此是 none：既不是 v1 也不是 v2", async () => {
    const { bed, client } = await connected();

    expect(client.getProtocolEra()).toBe("legacy");

    expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: true } });

    const bridge = bed.mcp.connections.taskBridgeOf(bed.cwd, NAME);
    expect(bridge?.generation).toBe("none");
  });

  it("generation 是 none 时一次调用当场回结果：不交任务句柄，也不在这条路上等", async () => {
    const { bed } = await connected();
    const bridge = bed.mcp.connections.taskBridgeOf(bed.cwd, NAME);
    if (bridge === undefined) throw new Error("这一条连接上应该建得起任务桥");

    const call = await bridge.call({ tool: "quiet", args: {} });

    expect(call.kind).toBe("immediate");
    if (call.kind !== "immediate") throw new Error("这一档不该交任务句柄");
    expect(call.outcome).toEqual({
      status: "completed",
      result: { content: [{ type: "text", text: "nothing asked" }] },
    });
  });

  it("按任务 id 取一个从没发起过的任务：交回一句说清「这里没有这个任务」的句子，不是空结果", async () => {
    const { bed } = await connected();
    const bridge = bed.mcp.connections.taskBridgeOf(bed.cwd, NAME);
    if (bridge === undefined) throw new Error("这一条连接上应该建得起任务桥");

    await expect(bridge.getResult("task-never-started")).rejects.toThrow(
      `MCP server "${NAME}" has no task "task-never-started": the task was not started by this run, or it ended before this process learned of it`,
    );
  });

  it("同一个 client 上不许同时挂两个桥：第二个当场抛（适配器是独占的）", async () => {
    const { client } = await connected();
    const first = new McpTaskBridge({ client, server: NAME, log: quiet });
    try {
      expect(() => new McpTaskBridge({ client, server: NAME, log: quiet })).toThrow(
        /already active/,
      );
    } finally {
      await first.close();
    }
  });

  it("close 之后适配器从 client 上摘掉：同一个 client 上还能再建一个桥", async () => {
    const { client } = await connected();
    const first = new McpTaskBridge({ client, server: NAME, log: quiet });
    expect(first.generation).toBe("none");
    await first.close();

    const second = new McpTaskBridge({ client, server: NAME, log: quiet });
    expect(second.generation).toBe("none");
    await second.close();
  });
});

describe("工具声明那一档 → 这次调用怎么提议", () => {
  it("四格各自对得上：required→require、optional→prefer、forbidden→forbid、没声明就什么都不说", () => {
    expect(taskPreferenceOf("required")).toBe("require");
    expect(taskPreferenceOf("optional")).toBe("prefer");

    expect(taskPreferenceOf("forbidden")).toBe("forbid");
    expect(taskPreferenceOf(undefined)).toBeUndefined();
  });
});
