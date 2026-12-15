/**
 * 内容里的那一格「代」：内部 JSON 上的 `"version": 2`（`app/generation.ts`）。
 *
 * 路径隔离（`<数据根>/v2/`）管的是「谁的目录」，这一格管的是「这一份文件的形状是哪一代」—— 文件会被
 * 拷走、被手抄、项目级那几份还跨版本共享，路径管不到那些情形。五条判据，一条盯一个错法：
 *
 * 1. **数据根里一份旧形状的 `config.json`（没有那一格）→ 拒**，而且**不是**「读不懂就恢复出厂」：
 *    那一份被改名留档、被换成出厂默认，就是把「不是这一代」悄悄变成「用户配置没了」；
 * 2. **写明了别的代数（`version: 1`）→ 拒**，句子说清是哪一代写的、这一代是几；
 * 3. **项目级那一份（`<项目>/.agents/sub-agents/*.json`）没有那一格 → 照读**（手写是常态）；
 *    写明了别的代数 → 拒；数据根那一层（`own`）反过来：缺那一格就是拒；
 * 4. **写必带**：这一代播下去的 `config.json`、写出去的定义都带着 `2`，读回来还是 `2`；
 * 5. **`mcp.json` 不受这一格管**：那一份没有 `version` 也读得进来，这一代写出去的也不带它（那五层链
 *    与文件形状是 MCP 生态的，塞我们自己的字段会让别人的工具对不上）。
 */
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { testSeed } from "../../test/bed.js";
import type { ConfigFile } from "../config/Config.js";
import { pathsFor, type HostPaths } from "../host/paths.js";
import { mcpFilePath } from "../plugins/mcp/discover.js";
import { mcp } from "../plugins/mcp/index.js";
import { scanSubAgentDir } from "../plugins/subagents/discover.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { App } from "./App.js";

/** 一份数据根：路径全由 `pathsFor` 给（用例不自己拼那一层） */
async function dataRoot(prefix: string): Promise<{ root: string; paths: HostPaths }> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  return { root, paths: pathsFor(root) };
}

/** 一个打到 `config.json` 上的读写口（宿主那一份 `configFileAt` 的同一形态） */
function configFileAt(path: string): ConfigFile {
  return {
    async read(): Promise<unknown> {
      try {
        return JSON.parse(await readFile(path, "utf-8")) as unknown;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
        throw cause;
      }
    },
    async write(document: unknown): Promise<void> {
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, `${JSON.stringify(document, null, 2)}\n`, "utf-8");
    },
  };
}

/** 一颗根：日志那一格由调用方给（「说了一句什么」也是这几条用例的判据） */
function appAt(paths: HostPaths, warnings: string[] = []): App {
  return new App({
    seed: testSeed(),
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: configFileAt(paths.configFile),
    paths,
    log: { warn: (line) => warnings.push(line), error: (line) => warnings.push(line) },
  });
}

/** 一份手写的子代理定义（`version` 那一格由调用方定：不给就是手写的那一种） */
function subAgentDoc(id: string, name: string, fn: string, version?: number): string {
  const document: Record<string, unknown> = {
    ...(version === undefined ? {} : { version }),
    id,
    name,
    messages: [
      { role: "system", content: `${name}的提示词` },
      // 模板最后一条必须是 user（`subAgentOf` 的判据）：子代理那一把被叫起来时收到的就是它
      { role: "user", content: "任务在这里" },
    ],
    function: {
      name: fn,
      description: `${name}那一把`,
      parameters: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
    },
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

describe("内容里的代：内部 JSON 的 version 那一格", () => {
  it("① 数据根里一份旧形状的 `config.json`（没有那一格）：拒读，而且不走「恢复出厂」那条路", async () => {
    const { paths } = await dataRoot("agents-generation-missing-");
    await mkdir(paths.generationDir, { recursive: true });
    const legacy = JSON.stringify({ endpoints: [], models: [], defaultModel: "旧版那一台" }, null, 2);
    await writeFile(paths.configFile, `${legacy}\n`, "utf-8");

    const app = appAt(paths);
    await expect(app.start()).rejects.toThrow(/不是这一代的/);
    await expect(app.start()).rejects.toThrow(/config\.json/);

    // 那一份没被归档、没被换掉：一个字节都还是原来那一份
    expect(await readFile(paths.configFile, "utf-8")).toBe(`${legacy}\n`);
    expect(
      (await readdir(paths.generationDir)).filter((name) => name.includes(".broken")),
    ).toEqual([]);
  }, 30_000);

  it("② `version: 1`（任何不是 2 的数）：拒读，句子说清这一份写的是几", async () => {
    const { paths } = await dataRoot("agents-generation-wrong-");
    await mkdir(paths.generationDir, { recursive: true });
    await writeFile(
      paths.configFile,
      `${JSON.stringify({ version: 1, endpoints: [], models: [] }, null, 2)}\n`,
      "utf-8",
    );

    const app = appAt(paths);
    await expect(app.start()).rejects.toThrow(/不是这一代的/);
    await expect(app.start()).rejects.toThrow(/写的是 "version": 1/);
  }, 30_000);

  it("③ 项目级那一份缺那一格照读（手写是常态）、写明了别的代数才拒；数据根那一层缺了就拒", async () => {
    const { root, paths } = await dataRoot("agents-generation-shared-");
    const project = join(root, "project");
    const shared = join(project, ".agents", "sub-agents");
    await mkdir(shared, { recursive: true });
    await writeFile(join(shared, "hand-written.json"), subAgentDoc("hand-written", "手写的", "hand_written"), "utf-8");

    const quiet: string[] = [];
    const sharedRead = await scanSubAgentDir([shared], [], {
      warn: (line) => quiet.push(line),
      error: (line) => quiet.push(line),
    }, "shared");
    expect(sharedRead.map((one) => one.function.name)).toContain("hand_written");
    // 「缺那一格」不是错：一句都不该说
    expect(quiet.join("\n")).not.toContain("另一代写的");

    // 写明了是另一代的：拒读，并记一句说清
    await writeFile(
      join(shared, "other-generation.json"),
      subAgentDoc("other-generation", "另一代写的", "other_generation", 1),
      "utf-8",
    );
    const warned: string[] = [];
    const loud = { warn: (line: string) => warned.push(line), error: (line: string) => warned.push(line) };
    const afterShared = await scanSubAgentDir([shared], [], loud, "shared");
    expect(afterShared.map((one) => one.function.name)).toContain("hand_written");
    expect(afterShared.map((one) => one.function.name)).not.toContain("other_generation");
    expect(warned.join("\n")).toContain("另一代写的");

    // 数据根那一层（`own` 那一档）：缺那一格就是拒读 —— 那一层只由这一代写
    await mkdir(paths.subAgentsDir, { recursive: true });
    await writeFile(join(paths.subAgentsDir, "no-version.json"), subAgentDoc("no-version", "没有那一格", "no_version"), "utf-8");
    await writeFile(join(paths.subAgentsDir, "ours.json"), subAgentDoc("ours", "这一代的", "ours", 2), "utf-8");
    const ownWarned: string[] = [];
    const own = await scanSubAgentDir([paths.subAgentsDir], [], {
      warn: (line) => ownWarned.push(line),
      error: (line) => ownWarned.push(line),
    }, "own");
    expect(own.map((one) => one.function.name)).toEqual(["ours"]);
    expect(ownWarned.join("\n")).toContain("不是这一代的");
  }, 30_000);

  it("④ 写必带：这一代播下去的 `config.json` 与写出去的定义都带 2，读回来还是 2", async () => {
    const { paths } = await dataRoot("agents-generation-stamped-");
    const app = appAt(paths);
    await app.start();

    const seeded = JSON.parse(await readFile(paths.configFile, "utf-8")) as { version?: unknown };
    expect(seeded.version).toBe(2);
    expect(app.config.read().version).toBe(2);

    // 定义那一份：写口落盘的是这一代的印记（写进来的文档带不带那一格都一样）
    const written = await app.definitions.write("stamped", {
      id: "stamped",
      name: "Stamped",
      messages: [{ role: "system", content: "写下这一条的那一句" }],
    });
    expect(written.version).toBe(2);
    const onDisk = JSON.parse(await readFile(join(paths.agentsDir, "stamped.json"), "utf-8")) as {
      version?: unknown;
    };
    expect(onDisk.version).toBe(2);
    expect(app.definitions.document("stamped")?.version).toBe(2);
  }, 30_000);

  it("⑤ `mcp.json` 不受这一格管：没有那一格照样读，这一代写出去的也不带它", async () => {
    const { root, paths } = await dataRoot("agents-generation-mcp-");
    const project = join(root, "project");
    await mkdir(project, { recursive: true });
    await mkdir(paths.generationDir, { recursive: true });
    // 数据根那一层的那一份（位置从 `mcpFilePath` 取：那一层路径只有一处出处）
    const mcpFile = mcpFilePath("user", project, paths);
    await writeFile(
      mcpFile,
      `${JSON.stringify({ mcpServers: { handwritten: { command: "echo", args: ["hi"] } } })}\n`,
      "utf-8",
    );

    const warned: string[] = [];
    const app = appAt(paths, warned);
    app.install(mcp);
    await app.start();

    const service = app.module<{
      config: { servers(cwd?: string): Promise<readonly { id: string }[]> };
    }>("mcp");
    expect((await service?.config.servers(project))?.map((one) => one.id)).toContain("handwritten");
    // 一份没有 `version` 的 `mcp.json` 不是「不是这一代的」：那一句一句都不该出现
    expect(warned.join("\n")).not.toContain("不是这一代的");

    // 这一代写出去的那一份也不带那一格
    const seeded = JSON.parse(await readFile(mcpFile, "utf-8")) as Record<string, unknown>;
    expect(seeded.version).toBeUndefined();
    expect(Object.keys(seeded)).toEqual(["mcpServers"]);
  }, 30_000);
});
