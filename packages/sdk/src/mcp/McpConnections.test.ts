/**
 * 连接：一台真服务器连得上、清单原样过来、断了自己回到「没连」、配置里的目录与名字是身份。
 *
 * 这里起的是真的 `node` 子进程（`test/fixtures/` 里那两台用官方 `@modelcontextprotocol/server`
 * 搭的服务器），不 mock 协议层：这一域今天缺的正是「一行配置读进来之后连不连得上」这一整段，
 * 而任何替身都会把被测的那一段换成自己写的假货。
 *
 * 子进程一律收干净：`afterEach` 里 `dispose()` 先断连接（`disconnectAll` 会把 transport 关掉，
 * 子进程跟着走），再删临时目录；「服务器自己没了」那一条用例先手杀，杀完也走同一条收尾。
 */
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
} from "../test-support/mcp.js";
import { mcpFilePath } from "./discover.js";
import { LoadMcpTool } from "./mcpTools.js";
import { mcpSource } from "./McpSource.js";
import type { McpConnectable } from "./records.js";

/** 每一条用例一份台面（自己的临时目录、自己的连接表）；跑完一起收 */
const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

const NAME = "legacy";

/**
 * 一份台面 + 盘上一条指向夹具的 stdio 配置。
 *
 * `tag` 是这条子进程在这台机器上的唯一记认（多带一个夹具不读的 argv）：几条用例之间夹具的命令行
 * 一模一样，要杀掉「自己这一台」就得先分得清。
 */
async function bench(fixture: McpFixture, tag: string): Promise<McpTestbed> {
  const bed = await testbed("agents-mcp-connections-");
  beds.push(bed);
  await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
    [NAME]: stdioServer(fixture, tag),
  });
  return bed;
}

/** 盘上那一条现在长什么样（读的是 `McpConfig.servers`，也就是连接真正吃进去的那一份） */
async function configOf(bed: McpTestbed): Promise<McpConnectable> {
  const [config] = await bed.app.mcp.servers(bed.cwd);
  if (config === undefined) throw new Error("盘上那一条没有读出来");
  return config;
}

/** 一次调用本该失败时的那句句子（失败消息都是给人看的成品句，用例按整句比） */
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

    const manifest = await bed.app.mcpConnections.connect(bed.cwd, config);
    expect(bed.app.mcpConnections.state(bed.cwd, NAME)).toBe("connected");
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
      // 这台服务器没声明 resources / skills：两个清单都是空的，而不是「没问过」
      resources: [],
      skills: [],
    });
    // 清单与连接同生共死：连着的时候 `manifestOf` 交回的就是刚才那一份
    expect(bed.app.mcpConnections.manifestOf(bed.cwd, NAME)).toBe(manifest);
    expect(pidsOf("mcp-connect-manifest")).toHaveLength(1);
  });

  it("再连一次拿到的是同一份清单，也不另起一条连接（同一条连接不许建两份）", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-once");
    const config = await configOf(bed);

    const first = await bed.app.mcpConnections.connect(bed.cwd, config);
    const second = await bed.app.mcpConnections.connect(bed.cwd, config);

    expect(second).toBe(first);
    // 账上只有一条，子进程也只有一台
    expect(bed.app.mcpConnections.size).toBe(1);
    expect(pidsOf("mcp-connect-once")).toHaveLength(1);
  });

  it("目录按 resolve 归一：同一个目录的两种写法是同一台服务器的一条连接", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-key");
    const config = await configOf(bed);

    await bed.app.mcpConnections.connect(bed.cwd, config);

    // 结尾多一个斜杠不是另一个目录
    expect(bed.app.mcpConnections.state(`${bed.cwd}/`, NAME)).toBe("connected");
    expect(bed.app.mcpConnections.size).toBe(1);
  });

  it("stdio 没写 command、http 没写 url：建链之前就把话说清，失败的账留在表上是 error", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-half");

    expect(
      await rejectionOf(
        bed.app.mcpConnections.connect(bed.cwd, { id: "half", transport: "stdio" }),
      ),
    ).toBe(
      "MCP 服务器「half」配成了 stdio，但没写 command：这一条连不上，往它的配置里补一格「command」",
    );
    expect(
      await rejectionOf(
        bed.app.mcpConnections.connect(bed.cwd, { id: "httpy", transport: "http" }),
      ),
    ).toBe("MCP 服务器「httpy」配成了 http，但没写 url：这一条连不上，往它的配置里补一格「url」");

    // 没连成的两台也在账上，状态是 error（`size` 的口径是「连着的、连不上的、正在建的都算」）
    expect(bed.app.mcpConnections.state(bed.cwd, "half")).toBe("error");
    expect(bed.app.mcpConnections.state(bed.cwd, "httpy")).toBe("error");
    expect(bed.app.mcpConnections.size).toBe(2);
  });
});

describe("McpConnections 断连与对账", () => {
  it("服务器子进程被杀掉：这一条回到 disconnected、清单一起失效；`discover` 只对账不重连，再 `load_mcp` 才起新的一条", async () => {
    const bed = await bench("official-legacy-elicit-server.mjs", "mcp-connect-kill");
    const config = await configOf(bed);
    const connections = bed.app.mcpConnections;

    await connections.connect(bed.cwd, config);
    expect(pidsOf("mcp-connect-kill")).toHaveLength(1);

    // 服务器自己没了：transport 关掉，断线回调把状态标回 disconnected
    await killServer("mcp-connect-kill");
    await until(
      () => connections.state(bed.cwd, NAME) === "disconnected",
      "杀掉子进程之后状态回到 disconnected",
    );
    // 清单与连接同生共死
    expect(connections.manifestOf(bed.cwd, NAME)).toBeUndefined();
    expect(connections.clientOf(bed.cwd, NAME)).toBeUndefined();
    // 账上那一行还在：`size` 数的是「连着的、连不上的、正在建的」
    expect(connections.size).toBe(1);

    // 发现那一拍只重读 + 对账：配置没变，没有要断的，也一台都不重连
    await mcpSource(bed.app).discover(bed.cwd);
    expect(connections.state(bed.cwd, NAME)).toBe("disconnected");
    expect(pidsOf("mcp-connect-kill")).toHaveLength(0);

    // 再 `load_mcp` 一次才真的重连（懒连），起来的是新的一台子进程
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
    const connections = bed.app.mcpConnections;

    await connections.connect(bed.cwd, config);
    await connections.disconnect(bed.cwd, NAME);

    expect(connections.state(bed.cwd, NAME)).toBe("disconnected");
    expect(connections.manifestOf(bed.cwd, NAME)).toBeUndefined();
    // 子进程跟着 transport 一起走
    await until(() => pidsOf("mcp-connect-disconnect").length === 0, "断开之后子进程退出");

    // 断开不是遗忘：再连一次照旧能连上（配置还在盘上）
    await connections.connect(bed.cwd, config);
    expect(connections.state(bed.cwd, NAME)).toBe("connected");
    expect(pidsOf("mcp-connect-disconnect")).toHaveLength(1);
  });
});
