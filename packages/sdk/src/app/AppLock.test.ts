/**
 * 一个数据根只许一台 App 活着（`app/AppLock.ts`）：`new App` 那一瞬抢 `<数据根>/v2/run/app.lock`，
 * 抢不到就当场抛；`App.stop()` 收尾那一趟放开它。
 *
 * 四条：同进程第二台被拒（句子点名 pid 与数据根）；第一台收尾之后第二台起得来；陈旧锁（那个 pid 已经
 * 不在了）被接管并说一句；收尾之后盘上不再有那把锁。
 *
 * 为什么同进程的第二台就够了：跨进程那一条走的是同一把锁、同一句判据（`link` 撞上已有的那一份），
 * 跨进程的那一趟在真机上验（往数据根上起两台 `cli.js`）。
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { pathsUnder, tempDir, testSeed } from "../../test/bed.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";

import { App } from "./App.js";
import type { Log } from "./ports.js";

/** 这一份用例起过的临时数据根：`afterEach` 删掉 */
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** 一个不说话的日志（要读它那几行的用例自己交一份） */
const quiet: Log = { warn: () => undefined, error: () => undefined };

/** 某一个数据根上的那一台 App：内存库与内存字节，这一域不碰历史也不碰素材 */
function appAt(root: string, log: Log = quiet): App {
  return new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    paths: pathsUnder(root),
    seed: testSeed(),
    log,
  });
}

describe("一个数据根只许一台 App", () => {
  it("同一个数据根上第二台当场拒开，句子点名 pid 与数据根；第一台收尾之后第二台起得来", async () => {
    const root = await tempDir("agents-lock-");
    roots.push(root);

    const first = appAt(root);
    expect(() => appAt(root)).toThrow(
      `这份数据根上已经有一台 App 在跑（pid ${process.pid}, data root ${pathsUnder(root).dataRoot}）：同一数据根只许一台`,
    );
    // 第二台没起来，也没有把第一台那一把锁挪走
    expect(JSON.parse(await readFile(pathsUnder(root).appLockFile, "utf-8")).pid).toBe(process.pid);

    await first.stop();
    // 收尾放开了那一把锁：这一份数据根现在归下一台
    expect(existsSync(pathsUnder(root).appLockFile)).toBe(false);
    const second = appAt(root);
    await second.stop();
  });

  it("陈旧锁（那个 pid 已经不在）被接管，日志里说一句，锁里换成这一台的 pid", async () => {
    const root = await tempDir("agents-lock-");
    roots.push(root);
    const paths = pathsUnder(root);
    await mkdir(dirname(paths.appLockFile), { recursive: true });
    // 一个不会存在的 pid：Linux 的 pid 上界远在这个数之下
    const dead = 0x7ffffff;
    await writeFile(
      paths.appLockFile,
      `${JSON.stringify({ pid: dead, startedAt: "2026-12-18T00:00:00.000Z" })}\n`,
      "utf-8",
    );

    const lines: string[] = [];
    const app = appAt(root, { warn: (line) => lines.push(line), error: () => undefined });

    expect(lines.join("\n")).toContain(
      `Taking over the app lock left by pid ${dead} (started 2026-12-18T00:00:00.000Z): that process is gone`,
    );
    expect(JSON.parse(await readFile(paths.appLockFile, "utf-8")).pid).toBe(process.pid);

    await app.stop();
    expect(existsSync(paths.appLockFile)).toBe(false);
  });
});
