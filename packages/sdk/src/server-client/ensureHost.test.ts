/**
 * `ensureHost` 起的是哪一份：`entry` 说了算，没给才回落本进程的 `argv[1]`。
 *
 * 这一份起的是**真宿主**（`packages/host/dist/cli.js`，`pnpm -r build` 之后才有）：这条判据的代价与收益
 * 都在真进程上 —— 起错了那一份（拿本进程的入口去跑 `serve`）看到的现象只是「发现文件一直不出现」，
 * 一层假的子进程演不出这个。
 *
 * 用例自己的 `argv[1]` 是 vitest 的入口，所以第一条**不许**碰它：它要钉的正是「不给 `entry` 时那个
 * `argv[1]` 的默认值，在命令行这一侧是错的」。第二条才把它临时摆成宿主入口 —— 那是 ACP 那一路的形状
 * （进程本来就起在宿主入口上），钉住「回落这一条仍然成立」。
 *
 * 收尾：宿主 pid 从发现文件读，SIGTERM 之后轮询到它真的没了（`kill(pid, 0)` 判），临时数据根删掉。
 * `--port 0` 让系统挑端口，这台机器上并行跑的几份用例不会撞在同一个端口上。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { pathsFor, type HostPaths } from "../host/paths.js";
import { localToken } from "../credential/local.js";
import { isProcessAlive, readHostFile } from "../server/HostFile.js";
import type { HostAt } from "./ensureHost.js";
import { ensureHost } from "./ensureHost.js";
import { connectHost } from "./hostClient.js";

/**
 * 真宿主那一份入口：包根 `exports["."]` 指的也是它（`packages/host/package.json`），
 * 所以「宿主入口」这个名字只有一个答案。用 `import.meta.url` 相对定位，不靠 cwd ——
 * vitest 的 cwd 是包根，而这份用例在 `src/server-client/` 下面。
 */
const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

/** 这一份用例起过的每一台：`afterEach` 逐个收掉进程与临时目录 */
const launched: { readonly dir: string; readonly paths: HostPaths; readonly at: HostAt }[] = [];

afterEach(async () => {
  for (const one of launched.splice(0)) {
    await stopHost(one.at.info.pid);
    await rm(one.dir, { recursive: true, force: true });
  }
});

/**
 * 起一台，并把「怎么收」记进那一份。`options` 原样交给 `ensureHost`：这一份要验的就是它。
 */
async function launch(options?: { entry?: string }): Promise<{
  dir: string;
  paths: HostPaths;
  at: HostAt;
}> {
  const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
  const paths = pathsFor(dir);
  const at = await ensureHost(paths, options);
  launched.push({ dir, paths, at });
  return { dir, paths, at };
}

/**
 * 收掉一台宿主：先 SIGTERM（它自己会关库、清发现文件），轮询到进程真的没了；十秒还不走就 SIGKILL 再等。
 * 轮询而不是空等一个固定时长：宿主收到信号之后走的那一趟收尾有几毫秒到几百毫秒的浮动。
 */
async function stopHost(pid: number): Promise<void> {
  if (!isProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // 已经退了
    return;
  }
  try {
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 收尾退出`, 10_000);
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 就在这一下之前退了
    }
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 被 SIGKILL 收掉`, 10_000);
  }
}

/** 轮询到 `probe` 为真；到上界就抛，绝不空等一个固定时长 */
async function waitFor(probe: () => boolean, what: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等「${what}」超时（${String(timeoutMs)}ms）`);
}

/**
 * 把本进程的 `argv[1]` 临时摆成给定的值（`undefined` = 那条路平时拿不到的东西），跑完还原。
 *
 * 直接改 `process.argv` 是这一个进程里唯一的路（`launchPlan` 读的就是它）；还原放 `finally`，
 * 同一个 worker 里跑在后面的用例不会看见这一格被改过。
 */
async function withArgv1<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const original = process.argv[1];
  const argv = process.argv as unknown as (string | undefined)[];
  argv[1] = value;
  try {
    return await run();
  } finally {
    argv[1] = original;
  }
}

describe("ensureHost：拉起的到底是哪一份", () => {
  it("给了 entry：起的是那一份，与本进程的 argv[1] 无关", async () => {
    const { dir, paths, at } = await launch({ entry: HOST_ENTRY });

    // 命令行逐格：`node <宿主入口> serve --ai-zen-dir <数据根> --port 0`
    expect(at.spawned?.spawnargs).toEqual([
      process.execPath,
      HOST_ENTRY,
      "serve",
      "--ai-zen-dir",
      dir,
      "--port",
      "0",
    ]);
    // 这一条要钉的就是它：本进程的 argv[1]（vitest 那个入口）不许出现在子进程的命令行里
    expect(process.argv[1]).not.toBe(HOST_ENTRY);
    expect(at.spawned?.spawnargs).not.toContain(process.argv[1]);

    // 发现文件写出来了：五格都是在真宿主上读到的
    expect(at.info.pid).toBe(at.spawned?.pid);
    expect(at.info.dataRoot).toBe(dir);
    expect(at.info.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/);
    expect(at.info.version).not.toBe("");
    expect(at.info.startedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
    expect(readHostFile(paths.hostFile)).toEqual(at.info);
    expect(isProcessAlive(at.info.pid)).toBe(true);

    // 连得上：握手那一条 query 是 `host.initialize`（入参 void，宿主答得出自己的过程表与三个版本号）。
    // 令牌就是它自己写进 `run/token.v2` 的那一串（本机实例起来那一趟写的，客户端不手抄）
    const connection = await connectHost(at.info.url, { token: localToken(paths.tokenFile) });
    try {
      await expect(connection.query("host.initialize", undefined)).resolves.toHaveProperty(
        "protocolVersion",
        1,
      );
    } finally {
      await connection.close();
    }
  }, 30_000);

  it("没给 entry：回落 argv[1]（ACP 那一路就是这么用的）", async () => {
    // 宿主入口摆在 argv[1] 上：不给 entry 时，起出来的必须是这一份
    const at = await withArgv1(HOST_ENTRY, () => launch());
    expect(at.at.spawned?.spawnargs.slice(0, 2)).toEqual([process.execPath, HOST_ENTRY]);
    expect(at.at.info.dataRoot).toBe(at.dir);
    expect(isProcessAlive(at.at.info.pid)).toBe(true);
  }, 30_000);

  it("两样都没有：说清「没有能再跑一遍的东西」，一台也不起", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    try {
      const paths = pathsFor(dir);
      await expect(withArgv1(undefined, () => ensureHost(paths))).rejects.toThrow(
        "这个进程不是从一个脚本起来的，没有能再跑一遍的东西",
      );
      // 一句话都没有留下的意思：发现文件没写，目录下也没有拉起的痕迹
      expect(readHostFile(paths.hostFile)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
