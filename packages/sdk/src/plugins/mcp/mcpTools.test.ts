import { afterEach, describe, expect, it } from "vitest";

import {
  stdioServer,
  testbed,
  toolContext,
  writeServers,
  type McpTestbed,
} from "../../../test/bed.js";
import { mcpFilePath } from "./discover.js";
import { CallMcpTool, LoadMcpTool, ReadMcpResourceTool } from "./mcpTools.js";
import type { McpConnectable } from "./records.js";

const NAME = "legacy";

const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

async function bench(fixture: "official-legacy-elicit-server.mjs"): Promise<{
  bed: McpTestbed;
  config: McpConnectable;
}> {
  const bed = await testbed("agents-mcp-tools-");
  beds.push(bed);
  await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
    [NAME]: stdioServer(fixture, "mcp-tools"),
  });
  const [config] = await bed.mcp.config.servers(bed.cwd);
  if (config === undefined) throw new Error("盘上那条记录没有读出来");
  return { bed, config };
}

describe("load_mcp", () => {
  it("交回的清单里是那台服务器的工具：描述与 inputSchema 原样，技能那一片没声明就不占地方", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");

    const loaded = await new LoadMcpTool(bed.app, [config]).call(
      { server: NAME, include_manifest: true },
      toolContext({ cwd: bed.cwd }),
    );

    expect(JSON.parse(loaded)).toEqual({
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
    });

    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");
  });

  it("清单已经在手上时再 load 一次不重连：回到的是同一份清单，账上还是一条", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");
    const tool = new LoadMcpTool(bed.app, [config]);
    const ctx = toolContext({ cwd: bed.cwd });

    const first = await tool.call({ server: NAME, include_manifest: true }, ctx);
    const second = await tool.call({ server: NAME, include_manifest: true }, ctx);

    expect(second).toBe(first);
    expect(bed.mcp.connections.size).toBe(1);
  });

  it("带 reconnect: true：断开重连换一条新连接，清单照旧交回", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");
    const tool = new LoadMcpTool(bed.app, [config]);
    const ctx = toolContext({ cwd: bed.cwd });

    const first = await tool.call({ server: NAME, include_manifest: true }, ctx);
    const before = bed.mcp.connections.clientOf(bed.cwd, NAME);
    const again = await tool.call({ server: NAME, include_manifest: true, reconnect: true }, ctx);
    const after = bed.mcp.connections.clientOf(bed.cwd, NAME);

    expect(again).toBe(first);
    expect(before).toBeDefined();
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");
  });

  it("点名一台不在放行名单里的服务器：回「没有配置这一台」，一台都不去连", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");

    const loaded = await new LoadMcpTool(bed.app, [config]).call(
      { server: "ghost", include_manifest: true },
      toolContext({ cwd: bed.cwd }),
    );

    expect(loaded).toBe('❌ MCP server "ghost" is not configured');
    expect(bed.mcp.connections.size).toBe(0);
  });
});

describe("没连上的那几句", () => {
  it("call_mcp_tool 与 read_mcp_resource 对一台没连的服务器各回同一句「先 load_mcp」，都不去连它", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");
    const ctx = toolContext({ cwd: bed.cwd });

    expect(
      await new CallMcpTool(bed.app, [NAME]).call(
        { server: NAME, tool: "quiet", arguments: "{}" },
        ctx,
      ),
    ).toBe(`Call load_mcp to connect "${NAME}" first`);
    expect(
      await new ReadMcpResourceTool(bed.app, [NAME]).call({ server: NAME, uri: "skill://x" }, ctx),
    ).toBe(`Call load_mcp to connect "${NAME}" first`);

    expect(bed.mcp.connections.size).toBe(0);
    expect(config.id).toBe(NAME);
  });

  it("不在这一份放行名单里的服务器：call_mcp_tool 回「这里没有它」，并列出这里有的那几台", async () => {
    const { bed } = await bench("official-legacy-elicit-server.mjs");

    expect(
      await new CallMcpTool(bed.app, []).call(
        { server: NAME, tool: "quiet", arguments: "{}" },
        toolContext({ cwd: bed.cwd }),
      ),
    ).toBe(`❌ MCP server "${NAME}" is not available here. Available servers: (none)`);
    expect(bed.mcp.connections.size).toBe(0);
  });
});

describe("call_mcp_tool 真调一次", () => {
  it("声明的 description 里写了别名那一格：这台服务器的工具也能按 `mcp__<server>__<tool>` 直接调", () => {
    expect(new CallMcpTool({} as never, []).description).toContain("mcp__<server>__<tool>");
  });

  it("夹具上那把不用填表的工具：结果正文与服务器回的那句逐字相等", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");
    const ctx = toolContext({ cwd: bed.cwd });
    await bed.mcp.connections.connect(bed.cwd, config);

    const result = await new CallMcpTool(bed.app, [NAME]).call(
      { server: NAME, tool: "quiet", arguments: "{}" },
      ctx,
    );

    expect(result).toBe("nothing asked");
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");
  });

  it("夹具上那把中途要人填表的工具：这次调用背后没有会话，服务器收到的是取消", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");

    const ctx = toolContext({ cwd: bed.cwd });
    await bed.mcp.connections.connect(bed.cwd, config);
    const tool = new CallMcpTool(bed.app, [NAME]);

    const result = await tool.call(
      { server: NAME, tool: "deploy", arguments: '{"env":"staging"}' },
      ctx,
    );

    expect(result).toBe("action=cancel");

    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");
    expect(await tool.call({ server: NAME, tool: "quiet", arguments: "{}" }, ctx)).toBe(
      "nothing asked",
    );
  });

  it("arguments 解不开、或者不是对象串：把原因交回给模型，不去打服务器", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");
    const ctx = toolContext({ cwd: bed.cwd });
    await bed.mcp.connections.connect(bed.cwd, config);
    const tool = new CallMcpTool(bed.app, [NAME]);

    const broken = await tool.call({ server: NAME, tool: "quiet", arguments: "{not json" }, ctx);
    expect(String(broken).startsWith("❌ call_mcp_tool: arguments is not valid JSON (")).toBe(true);
    expect(String(broken)).toContain('expected a JSON object string such as {"key":"value"}');

    expect(await tool.call({ server: NAME, tool: "quiet", arguments: "[1,2]" }, ctx)).toBe(
      "❌ call_mcp_tool: arguments must be a JSON object string, got: [1,2]",
    );

    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");
    expect(bed.mcp.connections.manifestOf(bed.cwd, NAME)?.tools).toHaveLength(2);
  });
});
