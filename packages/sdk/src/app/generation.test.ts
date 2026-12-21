import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { testSeed } from "../../test/bed.js";
import { pathsFor } from "./paths.js";
import type { Paths } from "./App.js";
import { mcpFilePath } from "../plugins/mcp/discover.js";
import { McpPlugin } from "../plugins/mcp/index.js";
import { MemoryBlobs } from "../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../plugins/memory-store/MemoryStore.js";
import { App } from "./App.js";
import { MemoryStorePlugin } from "../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../plugins/definitions/index.js";
import { ConfigPlugin } from "../plugins/config/index.js";
import { SettingsPlugin } from "../plugins/settings/index.js";

async function dataRoot(prefix: string): Promise<{ root: string; paths: Paths }> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  return { root, paths: pathsFor(root) };
}

function appAt(paths: Paths, warnings: string[] = []): App {
  const app = new App({
    seed: testSeed(),
    paths,
    log: {
      info: (line) => warnings.push(line),
      warn: (line) => warnings.push(line),
      error: (line) => warnings.push(line),
    },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  return app;
}

describe("内容里的代：内部 JSON 的 version 那一格", () => {
  it("① 数据根里一份旧形状的定义（没有那一格）：拒读，而且不走「恢复出厂」那条路", async () => {
    const { paths } = await dataRoot("agents-generation-missing-");
    await mkdir(paths.agentsDir, { recursive: true });
    const legacy = JSON.stringify(
      {
        id: "default",
        name: "旧版那一条默认助手",
        messages: [{ role: "system", content: "旧版的提示词" }],
      },
      null,
      2,
    );
    const target = join(paths.agentsDir, "default.json");
    await writeFile(target, `${legacy}\n`, "utf-8");

    const app = appAt(paths);
    await expect(app.start()).rejects.toThrow(/不是当前版本的文件/);
    await expect(app.start()).rejects.toThrow(/default\.json/);

    expect(await readFile(target, "utf-8")).toBe(`${legacy}\n`);
    expect((await readdir(paths.agentsDir)).filter((name) => name.includes(".broken"))).toEqual([]);
  }, 30_000);

  it("② `version: 1`（任何不是 2 的数）：拒读，句子说清这一份写的是几", async () => {
    const { paths } = await dataRoot("agents-generation-wrong-");
    await mkdir(paths.agentsDir, { recursive: true });
    await writeFile(
      join(paths.agentsDir, "default.json"),
      `${JSON.stringify({ version: 1, id: "default", name: "另一代", messages: [] }, null, 2)}\n`,
      "utf-8",
    );

    const app = appAt(paths);
    await expect(app.start()).rejects.toThrow(/不是当前版本的文件/);
    await expect(app.start()).rejects.toThrow(/写的是 "version": 1/);
  }, 30_000);

  it("④ 写必带：写出去的定义都带着 2，读回来还是 2", async () => {
    const { paths } = await dataRoot("agents-generation-stamped-");
    const app = appAt(paths);
    await app.start();

    const written = await app.definitions.write("stamped", {
      id: "stamped",
      name: "Stamped",
      messages: [{ role: "system", content: "写下这条定义的那句话" }],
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

    const mcpFile = mcpFilePath("user", project, paths);
    await writeFile(
      mcpFile,
      `${JSON.stringify({ mcpServers: { handwritten: { command: "echo", args: ["hi"] } } })}\n`,
      "utf-8",
    );

    const warned: string[] = [];
    const app = appAt(paths, warned);
    app.use(new McpPlugin());
    await app.start();

    const service = app.mcp;
    if (service === undefined) throw new Error("这根上没有 app.mcp");
    expect((await service.config.servers(project))?.map((one) => one.id)).toContain("handwritten");

    expect(warned.join("\n")).not.toContain("不是当前版本的文件");

    const seeded = JSON.parse(await readFile(mcpFile, "utf-8")) as Record<string, unknown>;
    expect(seeded.version).toBeUndefined();
    expect(Object.keys(seeded)).toEqual(["mcpServers"]);
  }, 30_000);
});
