import { afterEach, describe, expect, it } from "vitest";

import {
  killServer,
  pidsOf,
  stdioServer,
  testbed,
  toolContext,
  until,
  writeServers,
  type McpFixture,
  type McpTestbed,
} from "../../../test/bed.js";
import { mcpFilePath } from "./discover.js";
import { LoadMcpTool } from "./mcpTools.js";
import { mcpSource } from "./McpSource.js";
import type { McpConnectable } from "./records.js";

const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

const NAME = "legacy";

async function bench(fixture: McpFixture, tag: string): Promise<McpTestbed> {
  const bed = await testbed("agents-mcp-connections-");
  beds.push(bed);
  await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
    [NAME]: stdioServer(fixture, tag),
  });
  return bed;
}

async function configOf(bed: McpTestbed): Promise<McpConnectable> {
  const [config] = await bed.mcp.config.servers(bed.cwd);
  if (config === undefined) throw new Error("盘上那条记录没有读出来");
  return config;
}

async function rejectionOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
  throw new Error("这一次调用本该失败");
}

describe("McpConnections 连一台真服务器", () => {
  it("连上之后清单里就是它声明的那些工具：描述与 inputSchema 原样过来，一条不多一条不少", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-manifest");
    const config = await configOf(bed);

    expect(config).toEqual({
      id: NAME,
      transport: "stdio",
      command: process.execPath,
      args: [expect.any(String), "--tag=mcp-connect-manifest"],
    });

    const manifest = await bed.mcp.connections.connect(bed.cwd, config);
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");
    expect(manifest).toEqual({
      tools: [
        {
          name: "deploy",
          description: "部署前先问一句",
          inputSchema: {
            type: "object",
            properties: { env: { type: "string" } },
            required: ["env"],
          },
        },
        {
          name: "quiet",
          description: "什么都不问",
          inputSchema: { type: "object", properties: {} },
        },
      ],

      resources: [],
      skills: [],
    });

    expect(bed.mcp.connections.manifestOf(bed.cwd, NAME)).toBe(manifest);
    expect(pidsOf("mcp-connect-manifest")).toHaveLength(1);
  });

  it("再连一次拿到的是同一份清单，也不另起一条连接（同一条连接不许建两份）", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-once");
    const config = await configOf(bed);

    const first = await bed.mcp.connections.connect(bed.cwd, config);
    const second = await bed.mcp.connections.connect(bed.cwd, config);

    expect(second).toBe(first);

    expect(bed.mcp.connections.size).toBe(1);
    expect(pidsOf("mcp-connect-once")).toHaveLength(1);
  });

  it("目录按 resolve 归一：同一个目录的两种写法是同一台服务器的一条连接", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-key");
    const config = await configOf(bed);

    await bed.mcp.connections.connect(bed.cwd, config);

    expect(bed.mcp.connections.state(`${bed.cwd}/`, NAME)).toBe("connected");
    expect(bed.mcp.connections.size).toBe(1);
  });

  it("stdio 没写 command、http 没写 url：建链之前就把话说清，失败的账留在表上是 error", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-half");

    expect(
      await rejectionOf(bed.mcp.connections.connect(bed.cwd, { id: "half", transport: "stdio" })),
    ).toBe(
      'MCP server "half" uses the stdio transport but has no command configured: the server cannot be connected, so add "command" to the configuration',
    );
    expect(
      await rejectionOf(bed.mcp.connections.connect(bed.cwd, { id: "httpy", transport: "http" })),
    ).toBe(
      'MCP server "httpy" uses the http transport but has no url configured: the server cannot be connected, so add "url" to the configuration',
    );

    expect(bed.mcp.connections.state(bed.cwd, "half")).toBe("error");
    expect(bed.mcp.connections.state(bed.cwd, "httpy")).toBe("error");
    expect(bed.mcp.connections.size).toBe(2);
  });
});

describe("McpConnections 断连与对账", () => {
  it("服务器子进程被杀掉：这一条回到 disconnected、清单一起失效；`discover` 只对账不重连，再 `load_mcp` 才起新的一条", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-kill");
    const config = await configOf(bed);
    const connections = bed.mcp.connections;

    await connections.connect(bed.cwd, config);
    expect(pidsOf("mcp-connect-kill")).toHaveLength(1);

    await killServer("mcp-connect-kill");
    await until(
      () => connections.state(bed.cwd, NAME) === "disconnected",
      "杀掉子进程之后状态回到 disconnected",
    );

    expect(connections.manifestOf(bed.cwd, NAME)).toBeUndefined();
    expect(connections.clientOf(bed.cwd, NAME)).toBeUndefined();

    expect(connections.size).toBe(1);

    await mcpSource(bed.app).discover(bed.cwd);
    expect(connections.state(bed.cwd, NAME)).toBe("disconnected");
    expect(pidsOf("mcp-connect-kill")).toHaveLength(0);

    const loaded = await new LoadMcpTool(bed.app, [config]).call(
      { server: NAME, include_manifest: false },
      toolContext({ cwd: bed.cwd }),
    );
    expect(JSON.parse(loaded)).toEqual({
      server: NAME,
      connected: true,
      tools: 2,
      resources: 0,
      skills: 0,
    });
    expect(connections.state(bed.cwd, NAME)).toBe("connected");
    expect(pidsOf("mcp-connect-kill")).toHaveLength(1);
  });

  it("断开一台之后状态回到 disconnected、清单跟着没了，账上那一行仍在（同一个目录还能再连）", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-disconnect");
    const config = await configOf(bed);
    const connections = bed.mcp.connections;

    await connections.connect(bed.cwd, config);
    await connections.disconnect(bed.cwd, NAME);

    expect(connections.state(bed.cwd, NAME)).toBe("disconnected");
    expect(connections.manifestOf(bed.cwd, NAME)).toBeUndefined();

    await until(() => pidsOf("mcp-connect-disconnect").length === 0, "断开之后子进程退出");

    await connections.connect(bed.cwd, config);
    expect(connections.state(bed.cwd, NAME)).toBe("connected");
    expect(pidsOf("mcp-connect-disconnect")).toHaveLength(1);
  });
});
