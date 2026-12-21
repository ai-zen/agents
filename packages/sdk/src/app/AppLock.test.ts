import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { pathsUnder, tempDir, testSeed } from "../../test/bed.js";
import { MemoryBlobs } from "../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../plugins/memory-store/MemoryStore.js";

import { App } from "./App.js";
import type { Log } from "./ports.js";
import { MemoryStorePlugin } from "../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../plugins/definitions/index.js";
import { ConfigPlugin } from "../plugins/config/index.js";
import { SettingsPlugin } from "../plugins/settings/index.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const quiet: Log = { info: () => undefined, warn: () => undefined, error: () => undefined };

function appAt(root: string, log: Log = quiet): App {
  const app = new App({
    paths: pathsUnder(root),
    seed: testSeed(),
    log,
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  return app;
}

describe("一个数据根只许一台 App", () => {
  it("同一个数据根上第二台当场拒开，句子点名 pid 与数据根；第一台收尾之后第二台起得来", async () => {
    const root = await tempDir("agents-lock-");
    roots.push(root);

    const first = appAt(root);
    expect(existsSync(pathsUnder(root).appLockFile)).toBe(false);
    await first.start();

    expect(JSON.parse(await readFile(pathsUnder(root).appLockFile, "utf-8")).pid).toBe(process.pid);

    const second = appAt(root);
    await expect(second.start()).rejects.toThrow(
      `数据根上已有一个 App 在运行（pid ${process.pid}，数据根 ${pathsUnder(root).dataRoot}）：同一数据根只允许运行一个 App`,
    );

    await first.stop();

    expect(existsSync(pathsUnder(root).appLockFile)).toBe(false);
    const third = appAt(root);
    await third.start();
    await third.stop();
  });

  it("陈旧锁（那个 pid 已经不在）被接管，日志里说一句，锁里换成这一台的 pid", async () => {
    const root = await tempDir("agents-lock-");
    roots.push(root);
    const paths = pathsUnder(root);
    await mkdir(dirname(paths.appLockFile), { recursive: true });

    const dead = 0x7ffffff;
    await writeFile(
      paths.appLockFile,
      `${JSON.stringify({ pid: dead, startedAt: "2026-12-18T00:00:00.000Z" })}\n`,
      "utf-8",
    );

    const lines: string[] = [];
    const app = appAt(root, {
      info: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: () => undefined,
    });

    expect(JSON.parse(await readFile(paths.appLockFile, "utf-8")).pid).toBe(dead);
    await app.start();

    expect(lines.join("\n")).toContain(
      `Taking over the app lock left by pid ${dead} (started 2026-12-18T00:00:00.000Z): that process is gone`,
    );
    expect(JSON.parse(await readFile(paths.appLockFile, "utf-8")).pid).toBe(process.pid);

    await app.stop();
    expect(existsSync(paths.appLockFile)).toBe(false);
  });
});
