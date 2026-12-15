/**
 * 配置那一份人可编辑文件（`config.json`）上的模块认领（`TRD.md` §4.3 末句）：`app/Rows.ts` 的
 * `claim("config", …)` 在配置这一份上落地的判据。
 *
 * 判据为什么是这几条：
 *
 * 1. **装了这一颗才要求那一格写得对，不装既不要求也不许拒**（§4.2 末句）。「拒」是 `Config.patch()`
 *    落盘前逐格问 `checkFile` 那一句；不装那一颗时同一个值必须照写进去 —— 否则核心就替一个不在的
 *    模块要求了它的格。
 * 2. **谁也不认的顶层键点名一句、忽略掉了**（§4.3 末句「未知格照旧丢掉并留一句」）：认得的 = 核心
 *    自己那几格（`Config.ts` 的 `CORE_CONFIG_FIELDS`）加认领表上那几格（现读 `rows`）。不点名的代价是
 *    用户手写错一个字母时界面上什么也不会说；刷屏的代价是 `reload()` 在每一笔 `patch()` 尾上都会跑，
 *    所以同一个键只说一次。
 *
 * 认领方在这里是**用例自己造的那一颗**（{@link claimant}），不是哪一颗产品模块：这一份判的是「认领」
 * 这个机制本身 —— 哪一颗产品模块认哪一格是它自己那一侧的判据（`plugins/auto-refresh` 那一条）。
 *
 * 台面是一个真 `App`（真的配置域、真的认领表），只有盘上那份配置是内存里的一个读写口：这几条判的
 * 是配置这一域的读写，不碰数据根上别的文件，所以不必 `app.start()`。
 */
import { describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import type { Plugin } from "../app/Plugin.js";
import type { RowCells } from "../app/Rows.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../test/bed.js";
import type { ConfigFile } from "./Config.js";

/** 用例自己那一格：一份 `config.json` 的顶层键，谁也不认它（除非装上 {@link claimant}） */
const CELL = "demoCell";

/**
 * 一条只认领配置里一格的小插件：`checkFile` 要求那一格是一个正数（判据本身是什么这里不重要，
 * 要的是「谁在判」—— 装上这一颗才有这一判）。
 */
function claimant(): Plugin {
  const cells: RowCells = {
    key: "config-cell-claimant",
    fileKey: CELL,
    // 配置那一份没有抬顶格那一步；`fold` 是 `RowCells` 共享的那一格（会话行要它）
    fold: () => ({}),
    checkFile: (document) => {
      if (typeof document[CELL] !== "number") throw new Error(`${CELL} 得是数字`);
    },
  };
  return {
    id: "config-cell-claimant",
    install(app: App): void {
      app.rows.claim("config", cells);
    },
  };
}

/**
 * 一份这一代写下的 `config.json`：`version` 那一格必须有（`Config.reload()` 按它判这一份是谁写的，
 * 缺了它整份被拒）。
 */
function configDocument(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { version: 2, ...extra };
}

/** 盘上那份配置：一个内存读写口，`written` 记着写下去过几笔 */
interface Disk {
  readonly file: ConfigFile;
  readonly written: Record<string, unknown>[];
}

function diskOf(document: Record<string, unknown>): Disk {
  let onDisk = document;
  const written: Record<string, unknown>[] = [];
  return {
    written,
    file: {
      // 交回一份副本：`Config.patch()` 的合并会改它手里的那一份
      read: async () => JSON.parse(JSON.stringify(onDisk)) as unknown,
      write: async (next: unknown) => {
        onDisk = next as Record<string, unknown>;
        written.push(onDisk);
      },
    },
  };
}

interface Testbed {
  readonly app: App;
  readonly disk: Disk;
  /** 这一台根写下的日志行（`app.log`）：「点名了哪一格」就是从这里读的 */
  readonly warnings: string[];
}

/** 一台根；`plugins` 是这一条用例要装的那几颗 —— 装与不装正是第一条判据 */
function testbed(document: Record<string, unknown>, plugins: readonly Plugin[] = []): Testbed {
  const disk = diskOf(document);
  const warnings: string[] = [];
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: disk.file,
    paths: pathsUnder("/tmp/agents-config-cells"),
    log: { warn: (line) => warnings.push(line), error: (line) => warnings.push(line) },
    seed: testSeed(),
  });
  for (const plugin of plugins) app.install(plugin);
  return { app, disk, warnings };
}

describe("配置里模块认领的那一格", () => {
  it('认领落在认领表里 `config` 那一份上（`rows.claims("config")` 认得到这一格）', () => {
    const { app } = testbed(configDocument(), [claimant()]);
    expect(app.rows.claims("config").map((cells) => cells.fileKey)).toEqual([CELL]);
  });

  it("装上那一颗：那一格写成它不认的值 → 写盘前就拒，盘上一个字节没动", async () => {
    const { app, disk } = testbed(configDocument(), [claimant()]);
    await app.config.reload();

    await expect(app.config.patch({ [CELL]: "nope" })).rejects.toThrow(`${CELL} 得是数字`);
    expect(disk.written).toHaveLength(0);
  });

  it("装了才要求那一格：写对了照写；不装那一颗，同一个值照写、不拒", async () => {
    const installed = testbed(configDocument(), [claimant()]);
    await installed.app.config.reload();
    await installed.app.config.patch({ [CELL]: 7 });
    expect(installed.app.config.read()[CELL]).toBe(7);

    // 不装那一颗的时候谁也不会替它要求那一格：同一个值照样写得进去（§4.2 末句）
    const bare = testbed(configDocument());
    await bare.app.config.reload();
    await bare.app.config.patch({ [CELL]: "nope" });
    expect(bare.app.config.read()[CELL]).toBe("nope");
  });

  it("谁也不认的顶层键：点名一句、忽略掉了，同一个键只说一次，盘上那一份一个字不改", async () => {
    // 认领的那一格（装上那一颗之后认得了）与核心那几格（`version`）都不该被点名：再加一格谁也不认的
    const { app, disk, warnings } = testbed(configDocument({ [CELL]: 7, pollIntervalMs: 5000 }), [
      claimant(),
    ]);
    await app.config.reload();

    const named = warnings.filter((line) => line.includes("unknown field"));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("pollIntervalMs");
    expect(named[0]).toContain("ignored");

    // `reload()` 在每一笔 `patch()` 尾上都会跑，同一句不重复说
    await app.config.reload();
    await app.config.patch({ autoTitle: false });
    expect(warnings.filter((line) => line.includes("unknown field"))).toHaveLength(1);

    // 「丢掉」是没有任何一处读它：盘上那一份原样留着（`read()` 交回的是人写下的那一份）
    expect(app.config.read().pollIntervalMs).toBe(5000);
    expect(disk.written).toHaveLength(1);
  });
});
