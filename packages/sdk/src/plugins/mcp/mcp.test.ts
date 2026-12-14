/**
 * `mcp` 这一颗模块（`TRD.md` §9 的那一行）：`app.mcp` 是它挂上去的服务，收尾也归它自己做。
 *
 * 一处一测，测的是「人不这么写就会漏掉」的两件事：
 *
 * - **停宿主是核心触发的那一拍，而要紧的东西在模块手里。** 连接表握着 stdio 的子进程与 HTTP 的长连接；
 *   核心不认识 `mcp` 这个名字（§9 末句），它只能按 `Modules.close()` 把「服务上写着 `close()`」的那几个
 *   等一遍。漏掉这一跳的表现不是报错，是**进程退不干净**：那几台子进程留在机器上，而每一台用例都能过。
 *   所以这一条从外面看：`App.stop()` 之后连接表回到 `disconnected`，那台子进程真的没了。
 * - **同一台服务器只连一条。** 服务在根上只有一份（`app.mcp`），两次取到的必须是同一份；两份的话断开
 *   与空闲超时各看各的那一半，子进程于是没人收。
 * - **刷新之后盘上那一份归模块自己重读。** `workspace.refreshed` 是核心发的（`workspace/reload.ts`），
 *   这一模块订阅它自己重读自己那三层 `mcp.json`（`§6.1` 的 `on` 那一口）—— 核心不认识 `mcp`
 *   这个名字（`§9` 末句），所以那张回执里也没有它一格。这一条从外面看：真宿主、真刷新，回执是
 *   核心那两份的账，而清单确实被这一模块重读过、对账断掉的那一条记了一行日志。
 *
 * 这里起的是真的 `node` 子进程（`test/fixtures/` 那一台用官方 `@modelcontextprotocol/server` 搭的
 * 服务器），不 mock 协议层 —— 收尾要断的正是那一条真连接。
 */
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
import { reloadWorkspace } from "../../workspace/reload.js";

/** 每一条用例一份台面（自己的临时目录、自己的连接表）；跑完一起收 */
const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

const NAME = "legacy";

describe("mcp 这一模块", () => {
  it("停宿主：连接由模块自己断（`App.stop()` 的最后一步等的是 `Modules.close()`）", async () => {
    const tag = "mcp-module-close";
    const bed = await testbed("agents-mcp-module-");
    beds.push(bed);
    await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
      [NAME]: stdioServer("official-legacy-elicit-server.mjs", tag),
    });
    // 发现那一拍只读盘、不连；连接是 `load_mcp` 那一手懒建的，这里直接走连接表（同一件事）
    await mcpSource(bed.app).discover(bed.cwd);
    const [config] = await bed.mcp.config.servers(bed.cwd);
    if (config === undefined) throw new Error("盘上那一条没有读出来");
    await bed.mcp.connections.connect(bed.cwd, config);
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");
    expect(pidsOf(tag)).toHaveLength(1);

    await bed.app.stop();

    // 连接表那一行回到「没连」，不是「还连着但没人用」
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("disconnected");
    expect(bed.mcp.connections.manifestOf(bed.cwd, NAME)).toBeUndefined();
    // 真的子进程跟着走了：只看连接表那一格的话，「断了」与「进程还在」是分得开的
    await until(() => pidsOf(tag).length === 0, "停宿主之后那条子进程退出");
  }, 30_000);

  it("起来与收尾两头各一格：起来按装序、收尾按反序，一个抛错其余照做", async () => {
    const bed = await testbed("agents-mcp-module-");
    beds.push(bed);
    const trail: string[] = [];
    // 真的 `mcp` 那一颗也记一笔：它自己那两格是 `Mcp.start` / `Mcp.close`，不推 trail
    vi.spyOn(bed.mcp, "start").mockImplementation(async () => {
      trail.push("mcp.start");
    });
    vi.spyOn(bed.mcp, "close").mockImplementation(async () => {
      trail.push("mcp.close");
    });
    /** 一个只有这两格的服务；`boom` 那一颗在起来的路上抛 */
    const cell = (name: string, boom = false) => ({
      start: () => {
        trail.push(`${name}.start`);
        if (boom) throw new Error(`${name} 起不来`);
      },
      close: () => {
        trail.push(`${name}.close`);
      },
    });
    for (const [id, name, boom] of [
      ["probe-one", "one", false],
      ["probe-two", "two", true],
      ["probe-three", "three", false],
    ] as const) {
      bed.app.install({ id, install: (app) => app.provide(id, () => cell(name, boom)) });
    }

    // 起来：抛错不停在第一个 —— 排在它后面的那一颗照样起了；失败的折成一句点名的话
    await expect(bed.app.modules.start()).rejects.toThrow("这几个模块没起来：probe-two");
    expect(trail).toEqual(["mcp.start", "one.start", "two.start", "three.start"]);

    // 收尾：同一个次序反过来（后挂上的先收），`mcp` 那一颗排在最后
    trail.length = 0;
    await bed.app.modules.close();
    expect(trail).toEqual(["three.close", "two.close", "one.close", "mcp.close"]);
  }, 30_000);

  it("服务只有一份：`app.mcp` 与 `Mcp.of(app)` 拿到的是同一个对象", async () => {
    const bed = await testbed("agents-mcp-module-");
    beds.push(bed);
    // 两次取到两份的话：连接表是两张在途表，断开与空闲超时各看各的那一半
    expect(Mcp.of(bed.app)).toBe(bed.mcp);
    expect(Mcp.of(bed.app)).toBe(bed.app.module<Mcp>("mcp"));
  }, 30_000);

  it("项目刷新：这一模块自己重读自己那份清单，回执里没有它一格（核心不认识 `mcp`）", async () => {
    const tag = "mcp-module-refresh";
    const bed = await testbed("agents-mcp-module-");
    beds.push(bed);
    const file = mcpFilePath("workspace", bed.cwd, bed.paths);
    await writeServers(file, { [NAME]: stdioServer("official-legacy-elicit-server.mjs", tag) });
    // 走**装上那一颗**的来源（不是另造一个）：刷新对账要比的就是它手上那一份「上一次」
    const source = bed.app.sources.list().find((one) => one.id === "mcp");
    if (source === undefined) throw new Error("这一份台面的根上没有装上 mcp 那一条来源");
    await source.discover(bed.cwd);
    const [config] = await bed.mcp.config.servers(bed.cwd);
    if (config === undefined) throw new Error("盘上那一条没有读出来");
    await bed.mcp.connections.connect(bed.cwd, config);
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");

    // 盘上把那一条删掉：这一趟刷新之后，连接必须断，而「重读清单」是这一模块自己做的
    await writeServers(file, {});
    const row = bed.app.workspaces.ensure(bed.cwd);
    const reread = vi.spyOn(bed.mcp.config, "reload");
    const warned = vi.spyOn(bed.app.log, "warn");
    try {
      const report = await reloadWorkspace(bed.app, row.id);

      // 回执是核心自己那两份的账：里面没有这一模块的一格（字段就那几格，一格不多）
      expect(report.reread).toEqual({ config: true, definitions: true });
      expect(report.errors).toEqual([]);
      expect(Object.keys(report).sort()).toEqual(
        [
          "available",
          "before",
          "changed",
          "changes",
          "contents",
          "cwd",
          "errors",
          "live",
          "reread",
          "sources",
          "workspaceId",
        ].sort(),
      );
      // 清单是这一模块自己重读的：订阅那一头走的是同一个目录，不是核心按名字找到这里来
      expect(reread).toHaveBeenCalledWith(bed.cwd);
      // 对账照旧：断掉的那一条回到 `disconnected`，而且这一趟说得出是哪一条
      expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("disconnected");
      const dropped = warned.mock.calls.map(([line]) => String(line));
      expect(dropped.some((line) => line.includes("Dropped") && line.includes(NAME))).toBe(true);
    } finally {
      reread.mockRestore();
      warned.mockRestore();
    }
  }, 30_000);
});
