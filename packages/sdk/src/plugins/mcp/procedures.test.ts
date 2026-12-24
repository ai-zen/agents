import { afterEach, describe, expect, it } from "vitest";

import { HostError } from "../../app/errors.js";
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
} from "../../../test/bed.js";
import { mcpFilePath } from "./discover.js";
import { LoadMcpTool } from "./mcpTools.js";
import { Mcp } from "./Mcp.js";
import { mcpSource } from "./McpSource.js";

const NAME = "legacy";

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
  readonly mcp: Mcp;
  fileOf(layer: "workspaceAiZen" | "user"): string;
}

async function bench(): Promise<Bench> {
  const bed = await testbed("agents-mcp-procedures-");
  beds.push(bed);
  const row = bed.app.workspaces.ensure(bed.cwd, "这个项目");
  return {
    bed,
    workspaceId: row.id,
    ctx: { app: bed.app },
    mcp: bed.mcp,
    fileOf: (layer) => mcpFilePath(layer, bed.cwd, bed.paths),
  };
}

async function failureOf(run: () => unknown): Promise<HostError> {
  try {
    await run();
  } catch (cause) {
    if (cause instanceof HostError) return cause;
    throw cause;
  }
  throw new Error("这一次调用本该失败");
}

describe("mcp.servers.list", () => {
  it("回的是线上那一份：每条只有 scope 与 server 两格（文件路径不出网），停用的那一条也在", async () => {
    const { bed, workspaceId, mcp, fileOf } = await bench();
    await writeServers(fileOf("workspaceAiZen"), { alpha: { command: "node" } });
    await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
      beta: { url: "https://b" },
    });
    await writeServers(mcpFilePath("workspaceAgents", bed.cwd, bed.paths), {
      gamma: { command: "node", disabled: true },
    });

    expect(await mcp.listServers(workspaceId)).toEqual([
      { scope: "workspace", server: { id: "beta", transport: "http", url: "https://b" } },
      { scope: "workspaceAiZen", server: { id: "alpha", transport: "stdio", command: "node" } },
      {
        scope: "workspaceAgents",
        server: { id: "gamma", transport: "stdio", command: "node", disabled: true },
      },
    ]);
  });

  it("workspaceId 认不出来是 not-found / workspace-missing，而不是回一份空清单", async () => {
    const { mcp } = await bench();

    const failure = await failureOf(() => mcp.listServers("gone"));
    expect(failure.category).toBe("not-found");
    expect(failure.code).toBe("workspace-missing");
    expect(failure.message).toBe(
      'Cannot read the MCP configuration of workspace "gone": the store holds no such record',
    );
  });
});

describe("mcp.servers.update", () => {
  it("写一条之后回的是写完之后那一份（不必再发一次 list），盘上也确实是那一份", async () => {
    const { workspaceId, mcp, fileOf } = await bench();

    const result = await mcp.saveServer(workspaceId, "workspaceAiZen", {
      id: "mine",
      transport: "stdio",
      command: "/bin/sh",
    });

    expect(result).toEqual([
      {
        scope: "workspaceAiZen",
        server: { id: "mine", transport: "stdio", command: "/bin/sh" },
      },
    ]);

    expect(await readJson(fileOf("workspaceAiZen"))).toEqual({
      mcpServers: { mine: { command: "/bin/sh", type: "stdio" } },
    });
  });

  it("写进不可写的那一层：折成 unsupported / mcp-layer-not-writable，一份文件都不建", async () => {
    const { workspaceId, mcp, bed } = await bench();

    const failure = await failureOf(() =>
      mcp.saveServer(workspaceId, "workspace", {
        id: "mine",
        transport: "stdio",
        command: "/bin/sh",
      }),
    );
    const file = mcpFilePath("workspace", bed.cwd, bed.paths);
    expect(failure.category).toBe("unsupported");
    expect(failure.code).toBe("mcp-layer-not-writable");
    expect(failure.message).toBe(
      `MCP configuration "${file}" is not written by the host, so it cannot be modified`,
    );
  });

  it("这一层的文件解不开：折成 invalid-params / mcp-config-unreadable，不拿宿主那一份去覆盖它", async () => {
    const { workspaceId, mcp, fileOf } = await bench();
    await writeJson(fileOf("user"), { mcpServers: "半份配置" });

    const failure = await failureOf(() =>
      mcp.saveServer(workspaceId, "user", { id: "mine", transport: "stdio", command: "/bin/sh" }),
    );
    expect(failure.category).toBe("invalid-params");
    expect(failure.code).toBe("mcp-config-unreadable");
    expect(failure.message).toBe(
      `Could not read MCP configuration "${fileOf("user")}": the mcpServers field is not an object`,
    );
  });
});

describe("mcp.servers.delete", () => {
  it("删掉一条之后回的是删完之后那一份：那一层还剩几条就是几条", async () => {
    const { workspaceId, mcp, fileOf } = await bench();
    await writeServers(fileOf("workspaceAiZen"), {
      keep: { command: "node" },
      gone: { command: "node" },
    });

    expect(await mcp.removeServer(workspaceId, "workspaceAiZen", "gone")).toEqual([
      { scope: "workspaceAiZen", server: { id: "keep", transport: "stdio", command: "node" } },
    ]);
  });

  it("这一层里没有这个名字：折成 not-found / mcp-server-missing（删这一层什么也删不掉）", async () => {
    const { workspaceId, mcp, fileOf } = await bench();
    await writeServers(fileOf("workspaceAiZen"), { keep: { command: "node" } });

    const failure = await failureOf(() => mcp.removeServer(workspaceId, "workspaceAiZen", "ghost"));
    expect(failure.category).toBe("not-found");
    expect(failure.code).toBe("mcp-server-missing");
    expect(failure.message).toBe(
      `MCP configuration "${fileOf("workspaceAiZen")}" has no server named "ghost"`,
    );
  });

  it("删掉一条之后对账把它那条连接断掉：清单没了、子进程走了、账上那一行不再是连着", async () => {
    const { bed, workspaceId, mcp, fileOf } = await bench();
    await writeServers(fileOf("workspaceAiZen"), {
      [NAME]: stdioServer("official-legacy-elicit-server.mjs", "mcp-procedures-delete"),
    });
    const connections = bed.mcp.connections;

    const source = mcpSource(bed.app);
    await source.discover(bed.cwd);

    const [config] = await bed.mcp.config.servers(bed.cwd);
    if (config === undefined) throw new Error("盘上那条记录没有读出来");
    await new LoadMcpTool(bed.app, [config]).call(
      { server: NAME, include_manifest: false },
      toolContext({ cwd: bed.cwd }),
    );
    expect(connections.state(bed.cwd, NAME)).toBe("connected");
    expect(pidsOf("mcp-procedures-delete")).toHaveLength(1);

    const deleted = await mcp.removeServer(workspaceId, "workspaceAiZen", NAME);
    expect(deleted).toEqual([]);

    await source.discover(bed.cwd);
    expect(connections.state(bed.cwd, NAME)).toBe("disconnected");
    expect(connections.manifestOf(bed.cwd, NAME)).toBeUndefined();
    expect(connections.clientOf(bed.cwd, NAME)).toBeUndefined();
    await until(() => pidsOf("mcp-procedures-delete").length === 0, "删掉之后那条子进程退出");
  });
});
