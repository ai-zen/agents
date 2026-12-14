/**
 * 任务桥：一次 `tools/call` 到底当场回结果还是交一个任务句柄，以及「本仓的握手停在 2025-11-25」
 * 这句话在用例里长什么样。
 *
 * 能钉住的只有「none 那一档」：夹具那两台服务器都没声明任务能力（`capabilities.tasks`），所以包里
 * 判出来的档位是 `none` —— 一次调用当场回结果，永远不交句柄。`v1` 那一档（服务器回任务句柄、
 * 之后 `get_mcp_task_result` 去取）要一台真会接任务的服务器才走得到，`v2` 那一档还要一条协商到
 * 现代协议上的连接加包里要的 `rawDispatch`（两件事都不在这一层，理由写在 `McpConnections.ts` 与
 * `McpTaskBridge.ts` 的文件头）。这两档因此在这里钉不住，报告里写清了。
 */
import { afterEach, describe, expect, it } from "vitest";

import type { Client } from "@modelcontextprotocol/client";

import { stdioServer, testbed, writeServers, type McpTestbed } from "../../../test/bed.js";
import { mcpFilePath } from "./discover.js";
import { McpTaskBridge, taskPreferenceOf } from "./McpTaskBridge.js";
import type { Log } from "../../app/ports.js";
import type { McpConnectable } from "./records.js";

const NAME = "legacy";

/** 桥自己那两行日志在这一份用例里没有人看：交一个收下的 sink，不往 stderr 上写 */
const quiet: Log = { warn: () => undefined, error: () => undefined };

const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

/** 一份台面 + 一条已经连上的夹具连接：桥与 client 都要真连上之后才谈得上 */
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
  if (config === undefined) throw new Error("盘上那一条没有读出来");
  await bed.mcp.connections.connect(bed.cwd, config);
  const client = bed.mcp.connections.clientOf(bed.cwd, NAME);
  if (client === undefined) throw new Error("连上了却没有 client");
  return { bed, client, config };
}

describe("McpTaskBridge 在 2025-11-25 那一档握手下", () => {
  it("协议那一代是 legacy（握手停在 2025-11-25），任务那一档因此是 none：既不是 v1 也不是 v2", async () => {
    const { bed, client } = await connected();

    expect(client.getProtocolEra()).toBe("legacy");
    // 服务器只声明了 tools，没有任何任务能力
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
      `MCP 服务器「${NAME}」上没有任务「task-never-started」：它不是在这一次运行里发起的，或者在这个进程知道它之前就已经结束了`,
    );
  });

  it("同一个 client 上不许同时挂两个桥：第二个当场抛（适配器是独占的）", async () => {
    const { client } = await connected();
    const first = new McpTaskBridge(client, NAME, quiet);
    try {
      // 不摘掉第一个就再建一个，包里的 `adaptedClients` 会当场拦住
      expect(() => new McpTaskBridge(client, NAME, quiet)).toThrow(/already active/);
    } finally {
      await first.close();
    }
  });

  it("close 之后适配器从 client 上摘掉：同一个 client 上还能再建一个桥", async () => {
    const { client } = await connected();
    const first = new McpTaskBridge(client, NAME, quiet);
    expect(first.generation).toBe("none");
    await first.close();

    const second = new McpTaskBridge(client, NAME, quiet);
    expect(second.generation).toBe("none");
    await second.close();
  });
});

describe("工具声明那一档 → 这次调用怎么提议", () => {
  it("四格各自对得上：required→require、optional→prefer、forbidden→forbid、没声明就什么都不说", () => {
    expect(taskPreferenceOf("required")).toBe("require");
    expect(taskPreferenceOf("optional")).toBe("prefer");
    // `forbidden` 与「没声明」不是同一件事：前者是明确不要（要拦着任务参数），后者是不说话
    expect(taskPreferenceOf("forbidden")).toBe("forbid");
    expect(taskPreferenceOf(undefined)).toBeUndefined();
  });
});
