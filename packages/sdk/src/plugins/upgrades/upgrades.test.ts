import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { pathsFor } from "../../app/paths.js";
import type { Paths } from "../../app/App.js";
import { readVersionPin, writeVersionPin } from "./versionPin.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { testSeed } from "../../../test/bed.js";
import { Upgrades } from "./Upgrades.js";
import { UpgradesPlugin } from "./index.js";
import { upgradesRoutes } from "../trpc/routes/upgrades.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { DefinitionsPlugin } from "../definitions/index.js";
import { ConfigPlugin } from "../config/index.js";
import { SettingsPlugin } from "../settings/index.js";

const RUNNING = "2.0.0-alpha.11";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

interface Testbed {
  readonly root: string;
  readonly paths: Paths;
  readonly app: App;

  readonly exits: number[];
}

async function testbed(available = true): Promise<Testbed> {
  const root = await mkdtemp(join(tmpdir(), "agents-upgrades-"));
  const paths: Paths = { ...pathsFor(root), homeDir: join(root, "home") };
  const app = new App({
    paths,

    seed: testSeed(),
    versions: { host: RUNNING, sdk: "test", core: "test" },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  const exits: number[] = [];
  app.use(new UpgradesPlugin({ requestExit: (code) => exits.push(code) }));
  opened.push({ root, app });
  return { root, paths, app, exits };
}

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
    }),
  };
}

describe("upgrades 这一模块", () => {
  it("pin 先落盘、再请退出；回执仍是 `{ version, restarting: true }`", async () => {
    const root = await mkdtemp(join(tmpdir(), "agents-upgrades-"));
    const pinFile = join(root, "run", "next-version.json");
    const exits: number[] = [];

    const seenAtExit: (string | undefined)[] = [];
    const one = new Upgrades({
      versionPinFile: pinFile,
      installedVersion: () => RUNNING,
      requestExit: (code) => {
        seenAtExit.push(readVersionPin(pinFile)?.version);
        exits.push(code);
      },
      registryHas: async () => true,
    });

    try {
      const receipt = await one.upgrade("2.0.0-alpha.12");

      expect(receipt).toEqual({ version: "2.0.0-alpha.12", restarting: true });

      expect(exits).toEqual([75]);

      expect(seenAtExit).toEqual(["2.0.0-alpha.12"]);
      expect(readVersionPin(pinFile)?.version).toBe("2.0.0-alpha.12");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("拿不到的那一版：`version-not-available`，不退出、不写 pin", async () => {
    const root = await mkdtemp(join(tmpdir(), "agents-upgrades-"));
    const pinFile = join(root, "run", "next-version.json");
    const { upgrades: one, exits } = service(pinFile, { available: false });

    try {
      await expect(one.upgrade("9.9.9")).rejects.toMatchObject({
        category: "not-found",
        code: "version-not-available",
      });

      expect(exits).toEqual([]);
      expect(existsSync(pinFile)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("号不合格：`version-invalid`，一个字节都没写、registry 一次都没问", async () => {
    const root = await mkdtemp(join(tmpdir(), "agents-upgrades-"));
    const pinFile = join(root, "run", "next-version.json");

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
    const first = await testbed();
    writeVersionPin(first.paths.versionPinFile, {
      version: RUNNING,
      requestedAt: new Date(0).toISOString(),
    });
    await first.app.start();
    expect(readVersionPin(first.paths.versionPinFile)).toBeUndefined();

    const one = first.app.upgrades;
    if (one === undefined) throw new Error("这根上没有 app.upgrades");
    await expect(one.upgrade(RUNNING)).resolves.toEqual({ version: RUNNING, restarting: true });
    await first.app.stop();
    expect(readVersionPin(first.paths.versionPinFile)?.version).toBe(RUNNING);
    expect(first.exits).toEqual([75]);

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

  it("装上之后两样一起出现：服务挂在 `app.upgrades` 上、`host.upgrade` 进了路由表", async () => {
    const bed = await testbed();
    await bed.app.start();

    expect(bed.app.serviceNames).toEqual(["upgrades"]);
    expect(bed.app.upgrades).toBeDefined();
    expect(bed.app.routes.flatMap((routes) => Object.keys(routes))).toEqual(["host.upgrade"]);
    expect(upgradesRoutes["host.upgrade"]._def.type).toBe("mutation");
  });
});
