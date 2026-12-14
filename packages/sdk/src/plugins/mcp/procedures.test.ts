/**
 * 线上那三条过程（`config.mcp.list` / `.update` / `.delete`）：出门的形状、写回哪一层，以及
 * `McpConfig` 交回的那种「拒」怎么折成跨线的失败。
 *
 * 这一层的立身之本与 `McpConfig` 相反：那边「拒是一种结果，不是异常」，这边线上只认一个值或一次
 * 失败。所以两条都要断言：成功那一趟回的是**写完之后**的整份清单（客户端不必再发一次 list），
 * 失败那一趟的分类与业务码一个都不许换。
 *
 * 名字照旧版线上那一组（`config` 路由器下面），入参那一格叫 `scope` —— 读的一方按旧版取名字。
 */
import { afterEach, describe, expect, it } from "vitest";

import { HostError } from "../../shared/hostError.js";
import {
  pidsOf,
  readJson,
  stdioServer,
  testbed,
  toolContext,
  until,
  writeJson,
  writeServers,
  type McpTestbed,
} from "../../test-support/mcp.js";
import { mcpFilePath } from "./discover.js";
import { LoadMcpTool } from "./mcpTools.js";
import { mcpSource } from "./McpSource.js";
import { mcpHandlers } from "./procedures.js";

const NAME = "legacy";

/** 过程签名里那一格现场：这三条只用得到根，没有连接可断 */
interface CallContext {
  readonly app: McpTestbed["app"];
}

const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

interface Bench {
  readonly bed: McpTestbed;
  readonly workspaceId: string;
  readonly ctx: CallContext;
  readonly handlers: ReturnType<typeof mcpHandlers>;
  fileOf(layer: "workspaceAiZen" | "user"): string;
}

/** 一份台面 + 一行项目：`cwdOf` 要的是库上那一行，所以这条用例走真 `App`（内存库） */
async function bench(): Promise<Bench> {
  const bed = await testbed("agents-mcp-procedures-");
  beds.push(bed);
  const row = bed.app.workspaces.ensure(bed.cwd, "这一段项目");
  return {
    bed,
    workspaceId: row.id,
    ctx: { app: bed.app },
    handlers: mcpHandlers(bed.app),
    fileOf: (layer) => mcpFilePath(layer, bed.cwd, bed.paths),
  };
}

/** 一次调用本该失败时那个跨线的失败：分类与业务码都在这里面（过程实现可以同步交回，也可以交 promise） */
async function failureOf(run: () => unknown): Promise<HostError> {
  try {
    await run();
  } catch (cause) {
    if (cause instanceof HostError) return cause;
    throw cause;
  }
  throw new Error("这一次调用本该失败");
}

describe("config.mcp.list", () => {
  it("回的是线上那一份：每条只有 scope 与 server 两格（文件路径不出网），停用的那一条也在", async () => {
    const { bed, workspaceId, ctx, handlers, fileOf } = await bench();
    await writeServers(fileOf("workspaceAiZen"), { alpha: { command: "node" } });
    await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
      beta: { url: "https://b" },
    });
    await writeServers(mcpFilePath("workspaceAgents", bed.cwd, bed.paths), {
      gamma: { command: "node", disabled: true },
    });

    expect(await handlers["config.mcp.list"]({ workspaceId }, ctx)).toEqual({
      servers: [
        { scope: "workspace", server: { id: "beta", transport: "http", url: "https://b" } },
        { scope: "workspaceAiZen", server: { id: "alpha", transport: "stdio", command: "node" } },
        {
          scope: "workspaceAgents",
          server: { id: "gamma", transport: "stdio", command: "node", disabled: true },
        },
      ],
    });
  });

  it("workspaceId 认不出来是 not-found / workspace-missing，而不是回一份空清单", async () => {
    const { ctx, handlers } = await bench();

    const failure = await failureOf(() =>
      handlers["config.mcp.list"]({ workspaceId: "gone" }, ctx),
    );
    expect(failure.category).toBe("not-found");
    expect(failure.code).toBe("workspace-missing");
    expect(failure.message).toBe("读不出项目「gone」的 MCP 配置：库上没有这一行");
  });
});

describe("config.mcp.update", () => {
  it("写一条之后回的是写完之后那一份（不必再发一次 list），盘上也确实是那一份", async () => {
    const { workspaceId, ctx, handlers, fileOf } = await bench();

    const result = await handlers["config.mcp.update"](
      {
        workspaceId,
        scope: "workspaceAiZen",
        server: { id: "mine", transport: "stdio", command: "/bin/sh" },
      },
      ctx,
    );

    expect(result).toEqual({
      servers: [
        {
          scope: "workspaceAiZen",
          server: { id: "mine", transport: "stdio", command: "/bin/sh" },
        },
      ],
    });
    // 写回的是那一层的文件，且传输方式落在那一个标准键上
    expect(await readJson(fileOf("workspaceAiZen"))).toEqual({
      mcpServers: { mine: { command: "/bin/sh", type: "stdio" } },
    });
  });

  it("写进不可写的那一层：折成 unsupported / mcp-layer-not-writable，一份文件都不建", async () => {
    const { workspaceId, ctx, handlers, bed } = await bench();

    const failure = await failureOf(() =>
      handlers["config.mcp.update"](
        {
          workspaceId,
          scope: "workspace",
          server: { id: "mine", transport: "stdio", command: "/bin/sh" },
        },
        ctx,
      ),
    );
    const file = mcpFilePath("workspace", bed.cwd, bed.paths);
    expect(failure.category).toBe("unsupported");
    expect(failure.code).toBe("mcp-layer-not-writable");
    expect(failure.message).toBe(`MCP 配置「${file}」不由宿主写入`);
  });

  it("这一层的文件解不开：折成 invalid-params / mcp-config-unreadable，不拿宿主那一份去覆盖它", async () => {
    const { workspaceId, ctx, handlers, fileOf } = await bench();
    await writeJson(fileOf("user"), { mcpServers: "半份配置" });

    const failure = await failureOf(() =>
      handlers["config.mcp.update"](
        {
          workspaceId,
          scope: "user",
          server: { id: "mine", transport: "stdio", command: "/bin/sh" },
        },
        ctx,
      ),
    );
    expect(failure.category).toBe("invalid-params");
    expect(failure.code).toBe("mcp-config-unreadable");
    expect(failure.message).toBe(
      `读不出 MCP 配置「${fileOf("user")}」：它的 mcpServers 不是一个对象`,
    );
  });
});

describe("config.mcp.delete", () => {
  it("删掉一条之后回的是删完之后那一份：那一层还剩几条就是几条", async () => {
    const { workspaceId, ctx, handlers, fileOf } = await bench();
    await writeServers(fileOf("workspaceAiZen"), {
      keep: { command: "node" },
      gone: { command: "node" },
    });

    expect(
      await handlers["config.mcp.delete"](
        { workspaceId, scope: "workspaceAiZen", name: "gone" },
        ctx,
      ),
    ).toEqual({
      servers: [
        { scope: "workspaceAiZen", server: { id: "keep", transport: "stdio", command: "node" } },
      ],
    });
  });

  it("这一层里没有这个名字：折成 not-found / mcp-server-missing（删这一层什么也删不掉）", async () => {
    const { workspaceId, ctx, handlers, fileOf } = await bench();
    await writeServers(fileOf("workspaceAiZen"), { keep: { command: "node" } });

    const failure = await failureOf(() =>
      handlers["config.mcp.delete"]({ workspaceId, scope: "workspaceAiZen", name: "ghost" }, ctx),
    );
    expect(failure.category).toBe("not-found");
    expect(failure.code).toBe("mcp-server-missing");
    expect(failure.message).toBe(
      `MCP 配置「${fileOf("workspaceAiZen")}」里没有名为「ghost」的服务器`,
    );
  });

  it("删掉一条之后对账把它那条连接断掉：清单没了、子进程走了、账上那一行不再是连着", async () => {
    const { bed, workspaceId, ctx, handlers, fileOf } = await bench();
    await writeServers(fileOf("workspaceAiZen"), {
      [NAME]: stdioServer("official-legacy-elicit-server.mjs", "mcp-procedures-delete"),
    });
    const connections = bed.mcp.connections;
    // 发现那一拍记下「上一次有哪几台」，对账才有可比的东西
    const source = mcpSource(bed.app);
    await source.discover(bed.cwd);

    const [config] = await bed.mcp.config.servers(bed.cwd);
    if (config === undefined) throw new Error("盘上那一条没有读出来");
    await new LoadMcpTool(bed.app, [config]).call(
      { server: NAME, include_manifest: false },
      toolContext({ cwd: bed.cwd }),
    );
    expect(connections.state(bed.cwd, NAME)).toBe("connected");
    expect(pidsOf("mcp-procedures-delete")).toHaveLength(1);

    const deleted = await handlers["config.mcp.delete"](
      { workspaceId, scope: "workspaceAiZen", name: NAME },
      ctx,
    );
    expect(deleted).toEqual({ servers: [] });

    // 发现那一拍只断不连：配置里没有的那一台，连接不能再按旧口径用
    await source.discover(bed.cwd);
    expect(connections.state(bed.cwd, NAME)).toBe("disconnected");
    expect(connections.manifestOf(bed.cwd, NAME)).toBeUndefined();
    expect(connections.clientOf(bed.cwd, NAME)).toBeUndefined();
    await until(() => pidsOf("mcp-procedures-delete").length === 0, "删掉之后那条子进程退出");
  });
});
