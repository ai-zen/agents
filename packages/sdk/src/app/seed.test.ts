/**
 * 出厂清单那一格依赖的用例：**交进来的那一份**是唯一基线（`TRD.md §12`）。
 *
 * 三条判据，各盯着一个具体的错法：
 *
 * 1. **不交就报**：`AppDeps.seed` 缺一格时，根根本造不出来 —— 不许内置一份「空出厂」顶上。这一条
 *    用 JS 调用方那条路（脚本、别人装配的根）验，因为 TS 那一侧由类型挡，验不到真的会不会兜底。
 * 2. **基线是注入的那一份**：`Config.empty` 认的是交进来的 `seed.config`，不是某个常量 —— 换一份出厂
 *    清单，这条判据跟着换（`isSeedOf` 的四个边角：逐字相同 / 缺键 / 多一格 / 改过值）。
 * 3. **谁也不许就地改**：`factoryDocuments()` 交出来的是深拷贝，两个 `App` 各改各的。
 *
 * 用例自己写一份最小的出厂清单（`test/mcp.ts` 的 `testSeed`）：这一份不该依赖产品那几百行，否则产品
 * 清单里多一条模型就能让这里红或绿，而这一条用例判的不是「这一版出厂带哪几条模型」。
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { factoryDocuments } from "../factory/index.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { testSeed } from "../../test/bed.js";
import { App } from "./App.js";
import { Config } from "../config/Config.js";
import { stderrLog } from "./ports.js";
import { isSeedOf } from "./seed.js";

/** 一份能造根的 deps：只有 `paths` 落在临时目录里，库与字节都在内存 */
async function deps() {
  const root = await mkdtemp(join(tmpdir(), "agents-seed-"));
  return {
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => ({}), write: async () => {} },
    paths: {
      dataRoot: root,
      databaseFile: join(root, "db.sqlite"),
      blobDir: join(root, "blobs"),
      configFile: join(root, "config.json"),
      agentsDir: join(root, "agents"),
      subAgentsDir: join(root, "sub-agents"),
      homeDir: root,
    },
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

    // 深拷贝：改一份的另一份看不见（两个 `App` 各改各的）。要改的地方在类型上是只读的，这里绕开类型
    // 再改 —— 那正是「调用方真动了它」这条用例要验的事
    const mutable = first.config as unknown as { endpoints: { id: string }[] };
    mutable.endpoints.push({ id: "added-by-a-test" });
    expect(second.config.endpoints.some((row) => row.id === "added-by-a-test")).toBe(false);
    expect(factoryDocuments().config.endpoints.some((row) => row.id === "added-by-a-test")).toBe(
      false,
    );

    // 交出来的这一份本身是产品的整套出厂件：四条端点、27 条模型、3 条图片模型
    expect(second.config.endpoints.length).toBe(4);
    expect(second.config.models.length).toBe(27);
    expect(second.config.imageModels.length).toBe(3);
    expect(second.mcp.mcpServers["socket-pty"]).toBeDefined();
  });
});

describe("isSeedOf：基线是注入的那一份", () => {
  const seed = testSeed();

  it("逐字相同就是「没有人配过」", () => {
    expect(isSeedOf({ ...seed.config }, seed.config)).toBe(true);
    // 键的次序不看：JSON 键序是写盘时的顺序，不是谁的决定
    expect(isSeedOf(Object.fromEntries(Object.entries(seed.config).reverse()), seed.config)).toBe(
      true,
    );
  });

  it("缺键不算改过：老数据根上是旧版出厂文档播的，它比这一版老", () => {
    const older: Record<string, unknown> = { ...seed.config };
    delete older.language;

    expect(isSeedOf(older, seed.config)).toBe(true);
  });

  it("多一格、改过一格、不是对象：都算「用户配过」，保守方向不变", () => {
    expect(isSeedOf({ ...seed.config, mine: 1 }, seed.config)).toBe(false);
    expect(isSeedOf({ ...seed.config, language: "zh" }, seed.config)).toBe(false);
    expect(isSeedOf([], seed.config)).toBe(false);
    expect(isSeedOf(null, seed.config)).toBe(false);
    expect(isSeedOf("config.json", seed.config)).toBe(false);
  });

  it("换一份出厂清单，判据跟着换：同一份文档对 A 是出厂、对 B 不是", async () => {
    const other = testSeed();
    const document: Record<string, unknown> = { ...seed.config };

    // `testSeed()` 两次的形状相同，值也相同 —— 换成另一份「出厂」指的是改了值的合同
    expect(isSeedOf(document, other.config)).toBe(true);

    const configured: Config = new Config(
      { read: async () => document, write: async () => {} },
      { ...other.config, language: "zh" },
      stderrLog,
    );
    await configured.reload();
    expect(configured.empty).toBe(false);

    const plain = new Config(
      { read: async () => document, write: async () => {} },
      other.config,
      stderrLog,
    );
    await plain.reload();
    expect(plain.empty).toBe(true);
  });
});
