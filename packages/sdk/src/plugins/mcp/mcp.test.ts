import { afterEach, describe, expect, it, vi } from "vitest";

import {
  pidsOf,
  stdioServer,
  testbed,
  until,
  writeServers,
  type McpTestbed,
} from "../../../test/bed.js";
import { Mcp } from "./Mcp.js";
import { mcpFilePath } from "./discover.js";
import { mcpSource } from "./McpSource.js";

const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

const NAME = "legacy";

describe("mcp 这一模块", () => {
  it("停宿主：连接由模块自己断（`App.stop()` 的最后一步收的是它）", async () => {
    const tag = "mcp-module-close";
    const bed = await testbed("agents-mcp-module-");
    beds.push(bed);
    await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
      [NAME]: stdioServer("official-legacy-elicit-server.mjs", tag),
    });

    await mcpSource(bed.app).discover(bed.cwd);
    const [config] = await bed.mcp.config.servers(bed.cwd);
    if (config === undefined) throw new Error("盘上那条记录没有读出来");
    await bed.mcp.connections.connect(bed.cwd, config);
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");
    expect(pidsOf(tag)).toHaveLength(1);

    await bed.app.stop();

    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("disconnected");
    expect(bed.mcp.connections.manifestOf(bed.cwd, NAME)).toBeUndefined();

    await until(() => pidsOf(tag).length === 0, "停宿主之后那条子进程退出");
  }, 30_000);

  it("起来与收尾两头各一格：`App.start()` 起 mcp、`App.stop()` 收 mcp", async () => {
    const bed = await testbed("agents-mcp-module-", { start: false });
    beds.push(bed);
    const trail: string[] = [];

    const startSpy = vi.spyOn(Mcp.prototype, "start").mockImplementation(async () => {
      trail.push("mcp.start");
    });
    const closeSpy = vi.spyOn(Mcp.prototype, "close").mockImplementation(async () => {
      trail.push("mcp.close");
    });
    try {
      await bed.app.start();
      await bed.app.stop();
      expect(trail).toEqual(["mcp.start", "mcp.close"]);
    } finally {
      startSpy.mockRestore();
      closeSpy.mockRestore();
    }
  }, 30_000);

  it("服务只有一份：`app.mcp` 就是测试台拿到的那一颗", async () => {
    const bed = await testbed("agents-mcp-module-");
    beds.push(bed);

    expect(bed.app.mcp).toBe(bed.mcp);
  }, 30_000);

  it("项目刷新：这一模块自己重读自己那份清单，回执里没有它一格（核心不认识 `mcp`）", async () => {
    const tag = "mcp-module-refresh";
    const bed = await testbed("agents-mcp-module-");
    beds.push(bed);
    const file = mcpFilePath("workspace", bed.cwd, bed.paths);
    await writeServers(file, { [NAME]: stdioServer("official-legacy-elicit-server.mjs", tag) });

    const source = bed.app.sources.list().find((one) => one.id === "mcp");
    if (source === undefined) throw new Error("这一份台面的根上没有装上 mcp 那一条来源");
    await source.discover(bed.cwd);
    const [config] = await bed.mcp.config.servers(bed.cwd);
    if (config === undefined) throw new Error("盘上那条记录没有读出来");
    await bed.mcp.connections.connect(bed.cwd, config);
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");

    await writeServers(file, {});
    const row = await bed.app.workspaces.ensure(bed.cwd);
    const reread = vi.spyOn(bed.mcp.config, "reload");
    const warned = vi.spyOn(bed.app.log, "warn");
    try {
      const report = await bed.app.workspaces.reload(row.id);

      expect(report.reread).toEqual({ models: true, agents: true });
      expect(report.errors).toEqual([]);
      expect(Object.keys(report).sort()).toEqual(
        [
          "available",
          "cwd",
          "errors",
          "live",
          "not_refreshed",
          "reread",
          "sources",
          "workspace_id",
        ].sort(),
      );

      expect(reread).toHaveBeenCalledWith(bed.cwd);

      expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("disconnected");
      const dropped = warned.mock.calls.map(([line]) => String(line));
      expect(dropped.some((line) => line.includes("Dropped") && line.includes(NAME))).toBe(true);
    } finally {
      reread.mockRestore();
      warned.mockRestore();
    }
  }, 30_000);
});
