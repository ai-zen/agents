import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { factoryDocuments } from "../factory/index.js";
import { pathsFor } from "../host/paths.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { testSeed } from "../../test/bed.js";
import { App } from "./App.js";

async function deps() {
  const root = await mkdtemp(join(tmpdir(), "agents-seed-"));
  return {
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    paths: { ...pathsFor(root), homeDir: root },
  };
}

describe("AppDeps.seed：出厂清单只在构造时交进来", () => {
  it("交齐了四份文件就造得出根，`app.seed` 交回的就是交进去的那一份", async () => {
    const seed = testSeed();
    const app = new App({ ...(await deps()), seed });

    expect(app.seed).toBe(seed);
    expect(app.seed.config.defaultAgent).toBe("default");
  });

  it("完全没交 seed：构造那一刻就报，不内置一份空的顶上", async () => {
    const without = await deps();

    expect(() => new App(without as never)).toThrowError(/AppDeps\.seed 必给/);
  });

  it("四份里少一份（写成 undefined 的那一格）：报出来的是缺的那一格", async () => {
    const seed = testSeed();
    const without = await deps();

    expect(() => new App({ ...without, seed: { ...seed, mcp: undefined } } as never)).toThrowError(
      /AppDeps\.seed\.mcp 必给/,
    );
  });

  it("`factoryDocuments()` 每交一份都是新的：改一份不影响另一份，更不改到常量", async () => {
    const first = factoryDocuments();
    const second = factoryDocuments();

    const mutable = first.config as unknown as { endpoints: { id: string }[] };
    mutable.endpoints.push({ id: "added-by-a-test" });
    expect(second.config.endpoints.some((row) => row.id === "added-by-a-test")).toBe(false);
    expect(factoryDocuments().config.endpoints.some((row) => row.id === "added-by-a-test")).toBe(
      false,
    );

    expect(second.config.endpoints.length).toBe(4);
    expect(second.config.models.length).toBe(34);
    expect(second.config.imageModels.length).toBe(4);
    expect(second.mcp.mcpServers["socket-pty"]).toBeDefined();
  });
});
