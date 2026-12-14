/**
 * `upgrades` 这一颗模块（`TRD.md` §9 的那一行）：`app.upgrades` 与 `host.upgrade`，以及它自带的
 * 「版本 pin、registry 询问、退出码」。
 *
 * 这里量的是四件**写错了也不报错**的事 —— 它们都不会抛，只会让下一次启动跑的还是老版本：
 *
 * 1. **pin 先落盘、退出在后。** 反过来的话，启动方式可能在 pin 还不存在的那一刻就把服务启动，于是它拉起
 *    的还是老版本。判据是在 `requestExit` 被调到的那一刻**现读一次磁盘**（不是事后读）。
 * 2. **拿不到就不退出。** 「这一版不存在」要挡在弄死服务之前，而不是先退再说。
 * 3. **号不合格当场报 `version-invalid`**：挑版本是客户端的事，宿主只认一个具体号。
 * 4. **pin 的去留听理由。** 升级那一路留着（拉起那一侧正是要读它），正常关闭要清（留着它，启动方式会照着
 *    老 pin 把同一版再拉一遍），起来那一拍「正跑着的这一版就是 pin 上那一版」也要清。
 *
 * 台面是真的 `App`（真的模块容器、真的路由登记表、真的 `Modules.start` / `Modules.close`），只有两样是
 * 替身：**registry**（这一条用例的答案不该由网络决定）与**退出**（`process.exit` 会把跑用例的进程一起
 * 带走 —— 而这一层本来就不许自己退，它只说「请」）。
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { pathsFor, type HostPaths } from "../../host/paths.js";
import { readVersionPin, writeVersionPin } from "../../host/versionPin.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { testSeed } from "../../../test/bed.js";
import { Upgrades } from "./Upgrades.js";
import { upgrades } from "./index.js";
import { upgradesHandlers } from "./procedures.js";

/** 这一份构建自报的宿主版本：模块的判据 A（「磁盘上已经是它」）比的就是这一个数 */
const RUNNING = "2.0.0-alpha.11";

/** 起过的几台：`afterEach` 逐个收干净（先把根停掉再删目录，收尾那一步还要往数据根上写） */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

interface Testbed {
  readonly root: string;
  readonly paths: HostPaths;
  readonly app: App;
  /** 「请退出」收到的几个码，按收到次序 */
  readonly exits: number[];
}

/**
 * 一份台面：临时数据根 + 真装配起来的根，只装 `upgrades` 这一颗。
 *
 * 那一颗要的退出能力接在一份账上（`exits`），registry 交一份「说没有就是没有」的替身：这一条用例问的是
 * 「这一版拿不拿得到」，答案必须由用例给，不由网络给。
 */
async function testbed(available = true): Promise<Testbed> {
  const root = await mkdtemp(join(tmpdir(), "agents-upgrades-"));
  const paths: HostPaths = { ...pathsFor(root), homeDir: join(root, "home") };
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => ({}), write: async () => {} },
    paths,
    // 出厂清单由用例自己交一份最小的（`testSeed`）：用例不依赖产品那份默认实现
    seed: testSeed(),
    versions: { host: RUNNING, sdk: "test", core: "test" },
  });
  const exits: number[] = [];
  app.install(upgrades({ requestExit: (code) => exits.push(code) }));
  opened.push({ root, app });
  return { root, paths, app, exits };
}

/** 一份 `Upgrades`：与插件入口装的那一份同一形状，只把 registry 与退出换成替身 */
function service(
  pinFile: string,
  options: { readonly available?: boolean; readonly exits?: number[] } = {},
): { readonly upgrades: Upgrades; readonly exits: number[] } {
  const exits = options.exits ?? [];
  const available = options.available ?? true;
  return {
    exits,
    upgrades: new Upgrades({
      versionPinFile: pinFile,
      installedVersion: () => RUNNING,
      requestExit: (code) => exits.push(code),
      registryHas: async () => available,
      log: () => undefined,
    }),
  };
}

describe("upgrades 这一模块", () => {
  it("pin 先落盘、再请退出；回执仍是 `{ version, restarting: true }`", async () => {
    const root = await mkdtemp(join(tmpdir(), "agents-upgrades-"));
    const pinFile = join(root, "run", "next-version.v2.json");
    const exits: number[] = [];
    /** 请退出那一刻磁盘上是什么：现读一次，不是事后读 —— 事后读证明不了次序 */
    const seenAtExit: (string | undefined)[] = [];
    const one = new Upgrades({
      versionPinFile: pinFile,
      installedVersion: () => RUNNING,
      requestExit: (code) => {
        seenAtExit.push(readVersionPin(pinFile)?.version);
        exits.push(code);
      },
      registryHas: async () => true,
      log: () => undefined,
    });

    try {
      const receipt = await one.upgrade("2.0.0-alpha.12");

      expect(receipt).toEqual({ version: "2.0.0-alpha.12", restarting: true });
      // 退出码是 75，且只请了一次
      expect(exits).toEqual([75]);
      // 那一下之前 pin 已经在盘上，写的就是它
      expect(seenAtExit).toEqual(["2.0.0-alpha.12"]);
      expect(readVersionPin(pinFile)?.version).toBe("2.0.0-alpha.12");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("拿不到的那一版：`version-not-available`，不退出、不写 pin", async () => {
    const root = await mkdtemp(join(tmpdir(), "agents-upgrades-"));
    const pinFile = join(root, "run", "next-version.v2.json");
    const { upgrades: one, exits } = service(pinFile, { available: false });

    try {
      await expect(one.upgrade("9.9.9")).rejects.toMatchObject({
        category: "not-found",
        code: "version-not-available",
      });
      // 一次也没请退出：这一版不存在不该弄死服务
      expect(exits).toEqual([]);
      expect(existsSync(pinFile)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("号不合格：`version-invalid`，一个字节都没写、registry 一次都没问", async () => {
    const root = await mkdtemp(join(tmpdir(), "agents-upgrades-"));
    const pinFile = join(root, "run", "next-version.v2.json");
    /** registry 一次都不该被问到：范围与 tag 在出网之前就该被挡下 */
    let asked = 0;
    const exits: number[] = [];
    const one = new Upgrades({
      versionPinFile: pinFile,
      installedVersion: () => RUNNING,
      requestExit: (code) => exits.push(code),
      registryHas: async () => {
        asked += 1;
        return true;
      },
      log: () => undefined,
    });

    try {
      for (const wrong of ["latest", "^2.0.0", "2.0", ""]) {
        await expect(one.upgrade(wrong)).rejects.toMatchObject({
          category: "invalid-params",
          code: "version-invalid",
        });
      }
      expect(asked).toBe(0);
      expect(exits).toEqual([]);
      expect(existsSync(pinFile)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("pin 的去留：起来那一拍清掉「已经是这一版」的老 pin，升级那一路留着，正常关闭清掉", async () => {
    // ① 起来那一拍：pin 上写的就是正跑着的这一版 —— 那一趟升级已经完成，清掉
    const first = await testbed();
    writeVersionPin(first.paths.versionPinFile, {
      version: RUNNING,
      requestedAt: new Date(0).toISOString(),
    });
    await first.app.start();
    expect(readVersionPin(first.paths.versionPinFile)).toBeUndefined();

    // ② 升级那一路：pin 是这一次要留下的东西，收尾之后它还在。
    // 走的是模块自己那一份服务（`app.module<Upgrades>` 取回来的就是 `provide` 挂上的那一个），
    // 至于它有没有被登记进模块表 —— 下一条用例量那件事
    const one = first.app.module<Upgrades>("upgrades");
    if (one === undefined) throw new Error("模块表上没有 app.upgrades");
    await expect(
      upgradesHandlers(one)["host.upgrade"]({ version: RUNNING }, { app: first.app }),
    ).resolves.toEqual({ version: RUNNING, restarting: true });
    await first.app.stop();
    expect(readVersionPin(first.paths.versionPinFile)?.version).toBe(RUNNING);
    expect(first.exits).toEqual([75]);

    // ③ 正常关闭：没有理由的那一趟不许留着 pin —— 留着它，启动方式会照着老 pin 把同一版再拉一遍
    const second = await testbed();
    await second.app.start();
    writeVersionPin(second.paths.versionPinFile, {
      version: RUNNING,
      requestedAt: new Date(0).toISOString(),
    });
    await second.app.stop();
    expect(readVersionPin(second.paths.versionPinFile)).toBeUndefined();
    expect(second.exits).toEqual([]);
  });

  it("装上之后两样一起出现：模块名报得出来、`host.upgrade` 进了模块表", async () => {
    const bed = await testbed();
    await bed.app.start();

    expect(bed.app.modules.names()).toEqual(["upgrades"]);
    expect(bed.app.has("upgrades")).toBe(true);
    expect(bed.app.routes.list().map((table) => Object.keys(table))).toEqual([["host.upgrade"]]);
    expect(typeof bed.app.routes.handlers()["host.upgrade"]).toBe("function");
  });
});
