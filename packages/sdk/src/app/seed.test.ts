import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { factoryDocuments } from "../factory/index.js";
import { pathsFor } from "./paths.js";
import { MemoryBlobs } from "../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../plugins/memory-blobs/index.js";
import { MemoryStore } from "../plugins/memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../plugins/memory-store/index.js";
import { testSeed } from "../../test/bed.js";
import { App } from "./App.js";

async function deps() {
  const root = await mkdtemp(join(tmpdir(), "agents-seed-"));
  return {
    without: ["sqlite-store", "file-blobs"] as const,
    paths: { ...pathsFor(root), homeDir: root },
  };
}

function withMemory(app: App): App {
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  return app;
}

describe("AppDeps.seed：出厂清单可选，缺省用出厂那一份", () => {
  it("传了 seed：`app.seed` 交回的就是交进去的那一份", async () => {
    const seed = testSeed();
    const app = withMemory(new App({ ...(await deps()), seed }));

    expect(app.seed).toBe(seed);
    expect(app.seed.settings.defaultAgent).toBe("default");
  });

  it("完全没交 seed：构造照常成功，`app.seed` 是出厂清单", async () => {
    const app = withMemory(new App(await deps()));

    expect(app.seed.settings.defaultAgent).toBe("default");
    expect(app.seed.models.textModels.length).toBe(34);
    expect(app.seed.mcp.mcpServers["socket-pty"]).toBeDefined();
  });

  it("显式 `seed: undefined`：同样落回出厂清单", async () => {
    const app = withMemory(new App({ ...(await deps()), seed: undefined }));

    expect(app.seed.settings.defaultAgent).toBe("default");
    expect(app.seed.models.textModels.length).toBe(34);
    expect(app.seed.mcp.mcpServers["socket-pty"]).toBeDefined();
  });

  it("`factoryDocuments()` 每交一份都是新的：改一份不影响另一份，更不改到常量", async () => {
    const first = factoryDocuments();
    const second = factoryDocuments();

    const mutable = first.models as unknown as { endpoints: { id: string }[] };
    mutable.endpoints.push({ id: "added-by-a-test" });
    expect(second.models.endpoints.some((row) => row.id === "added-by-a-test")).toBe(false);
    expect(factoryDocuments().models.endpoints.some((row) => row.id === "added-by-a-test")).toBe(
      false,
    );

    expect(second.models.endpoints.length).toBe(4);
    expect(second.models.textModels.length).toBe(34);
    expect(second.models.imageModels.length).toBe(4);
    expect(second.mcp.mcpServers["socket-pty"]).toBeDefined();
  });
});
