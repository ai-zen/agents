/**
 * 五把工具里那三把（`load_mcp` / `call_mcp_tool` / `read_mcp_resource`）：清单从哪来、调用怎么走、
 * 没连上的时候各说哪一句。
 *
 * 这一层是模型看见的那一面，所以断言的是**工具交回的字符串本身**（不是「没抛错」）：模型读到的
 * 就是这几句，句子错了表现成「模型去猜参数有没有写错」。
 *
 * 真起子进程：`call_mcp_tool` 那两条走的是夹具（官方 server SDK 搭的服务器）真的回的正文，
 * 中间不 mock 协议层。
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  stdioServer,
  testbed,
  toolContext,
  writeServers,
  type McpTestbed,
} from "../test-support/mcp.js";
import { mcpFilePath } from "./discover.js";
import { CallMcpTool, LoadMcpTool, ReadMcpResourceTool } from "./mcpTools.js";
import type { McpConnectable } from "./records.js";

const NAME = "legacy";

const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

/** 一份台面 + 盘上一条指向夹具的配置；不自动连（「没连着」的那几句正要用它） */
async function bench(fixture: "official-legacy-elicit-server.mjs"): Promise<{
  bed: McpTestbed;
  config: McpConnectable;
}> {
  const bed = await testbed("agents-mcp-tools-");
  beds.push(bed);
  await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
    [NAME]: stdioServer(fixture, "mcp-tools"),
  });
  const [config] = await bed.app.mcp.servers(bed.cwd);
  if (config === undefined) throw new Error("盘上那一条没有读出来");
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
    // 这一把工具真的把连接建起来了（清单与连接同生共死）
    expect(bed.app.mcpConnections.state(bed.cwd, NAME)).toBe("connected");
  });

  it("清单已经在手上时再 load 一次不重连：回到的是同一份清单，账上还是一条", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");
    const tool = new LoadMcpTool(bed.app, [config]);
    const ctx = toolContext({ cwd: bed.cwd });

    const first = await tool.call({ server: NAME, include_manifest: true }, ctx);
    const second = await tool.call({ server: NAME, include_manifest: true }, ctx);

    expect(second).toBe(first);
    expect(bed.app.mcpConnections.size).toBe(1);
  });

  it("点名一台不在放行名单里的服务器：回「没有配置这一台」，一台都不去连", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");

    const loaded = await new LoadMcpTool(bed.app, [config]).call(
      { server: "ghost", include_manifest: true },
      toolContext({ cwd: bed.cwd }),
    );

    // 白名单先判：盘上没这一台，也不去连盘上有的那一台
    expect(loaded).toBe('❌ MCP server "ghost" is not configured');
    expect(bed.app.mcpConnections.size).toBe(0);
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

    // 这两把都不建连接（连是 `load_mcp` 的事）
    expect(bed.app.mcpConnections.size).toBe(0);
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
    expect(bed.app.mcpConnections.size).toBe(0);
  });
});

describe("call_mcp_tool 真调一次", () => {
  it("夹具上那把不用填表的工具：结果正文与服务器回的那句逐字相等", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");
    const ctx = toolContext({ cwd: bed.cwd });
    await bed.app.mcpConnections.connect(bed.cwd, config);

    const result = await new CallMcpTool(bed.app, [NAME]).call(
      { server: NAME, tool: "quiet", arguments: "{}" },
      ctx,
    );

    // 只有文本 → 一句字符串（不带任何包装）
    expect(result).toBe("nothing asked");
    expect(bed.app.mcpConnections.state(bed.cwd, NAME)).toBe("connected");
  });

  it("夹具上那把中途要人填表的工具：本仓不接 elicitation，调用以服务器答的 isError 收场，连接仍在", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");
    const ctx = toolContext({ cwd: bed.cwd });
    await bed.app.mcpConnections.connect(bed.cwd, config);
    const tool = new CallMcpTool(bed.app, [NAME]);

    const result = await tool.call(
      { server: NAME, tool: "deploy", arguments: '{"env":"staging"}' },
      ctx,
    );

    // 这一条连接没声明 elicitation 能力（`McpConnections.ts` 文件头第 3 条），服务器当场把它判成
    // 「问不了」：一句 isError 正文，不是「先 load_mcp」，也不是凭空编的一份填答
    expect(typeof result).toBe("string");
    const text = String(result);
    expect(text.startsWith("❌ Tool execution failed:\n")).toBe(true);
    expect(text).toContain("Cannot request input 'confirm' (elicitation/create)");
    expect(text).toContain("did not declare the required capability");

    // 失败的是这一次调用，不是这条连接：它还连着，下一把工具照常调得通
    expect(bed.app.mcpConnections.state(bed.cwd, NAME)).toBe("connected");
    expect(await tool.call({ server: NAME, tool: "quiet", arguments: "{}" }, ctx)).toBe(
      "nothing asked",
    );
  });

  it("arguments 解不开、或者不是对象串：把原因交回给模型，不去打服务器", async () => {
    const { bed, config } = await bench("official-legacy-elicit-server.mjs");
    const ctx = toolContext({ cwd: bed.cwd });
    await bed.app.mcpConnections.connect(bed.cwd, config);
    const tool = new CallMcpTool(bed.app, [NAME]);

    const broken = await tool.call({ server: NAME, tool: "quiet", arguments: "{not json" }, ctx);
    expect(String(broken).startsWith("❌ call_mcp_tool: arguments is not valid JSON (")).toBe(true);
    expect(String(broken)).toContain('expected a JSON object string such as {"key":"value"}');

    expect(await tool.call({ server: NAME, tool: "quiet", arguments: "[1,2]" }, ctx)).toBe(
      "❌ call_mcp_tool: arguments must be a JSON object string, got: [1,2]",
    );

    // 两次都没走到服务器：连接与清单原样在
    expect(bed.app.mcpConnections.state(bed.cwd, NAME)).toBe("connected");
    expect(bed.app.mcpConnections.manifestOf(bed.cwd, NAME)?.tools).toHaveLength(2);
  });
});
