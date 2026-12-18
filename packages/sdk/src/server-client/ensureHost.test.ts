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
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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

    // 发现文件写出来了：五格都是在真 App 上读到的。`at.spawned` 是那个启动器（`serve`）：它把 App 拉
    // 起来、报一句就退了，活下来的是发现文件上写的那一个 pid
    expect(at.info.pid).not.toBe(at.spawned?.pid);
    expect(at.info.dataRoot).toBe(dir);
    expect(at.info.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/);
    expect(at.info.version).not.toBe("");
    expect(at.info.startedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
    expect(readHostFile(paths.hostFile)).toEqual(at.info);
    expect(isProcessAlive(at.info.pid)).toBe(true);

    // 连得上：握手那一条 query 是 `host.initialize`（入参 void，宿主答得出自己的过程表与三个版本号）。
    // 令牌就是它自己写进 `v2/run/token` 的那一串（本机实例起来那一趟写的，客户端不手抄）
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

/**
 * 一份假 `npx`：只把自己的 argv 落到一份文件上，然后以 1 退出。
 *
 * `instant` 那一档不是脚本，是指向 `/bin/false` 的链接：它退得比任何壳都快（不起壳、不解释），
 * 于是「拉起到挂监听」那一段只要真的让了一拍，它就会先退掉 —— 竞态那一格就是靠这一档锁住的。
 */
async function withFakeNpx<T>(
  run: (at: { readonly marker: string }) => Promise<T>,
  mode: "record" | "instant" = "record",
): Promise<T> {
  const fakeBin = await mkdtemp(join(tmpdir(), "agents-ensure-host-bin-"));
  const marker = join(fakeBin, "argv.txt");
  const npx = join(fakeBin, "npx");
  if (mode === "instant" && process.platform !== "win32") {
    await symlink("/bin/false", npx);
  } else {
    await writeFile(npx, `#!/bin/sh\nprintf '%s\\n' "$@" > "${marker}"\nexit 1\n`, "utf8");
    await chmod(npx, 0o755);
  }
  const originalPath = process.env.PATH;
  process.env.PATH = `${fakeBin}:${originalPath ?? ""}`;
  try {
    return await run({ marker });
  } finally {
    process.env.PATH = originalPath;
    await rm(fakeBin, { recursive: true, force: true });
  }
}

/**
 * 发布安装那一支：客户端是 `npx @ai-zen/cli`、宿主没随包带，本地那一份给不出来 —— 这一趟只能按版本范围
 * 去 `npx` 拉，而不是回落 `argv[1]` 去起客户端自己。
 */
describe("ensureHost：本地没有那一份时按版本范围去 npx", () => {
  it("没有 pin、没有本地一份、给了范围：拉的是 @ai-zen/agents-host@<范围>", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    try {
      const paths = pathsFor(dir);
      // 两样都没有：没有 entry，本进程也不在宿主入口上，盘上也没有 pin
      await withFakeNpx(async ({ marker }) => {
        await expect(
          withArgv1(undefined, () => ensureHost(paths, { range: "^9.8.7" })),
        ).rejects.toThrow("起不来宿主");
        const lines = (await readFile(marker, "utf8")).trim().split("\n");
        expect(lines.slice(0, 2)).toEqual(["-y", "@ai-zen/agents-host@^9.8.7"]);
        expect(lines).toContain("serve");
        expect(lines).toContain(dir);
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  /**
   * 那条竞态的锁：拉起之后子进程当场退出（假 `npx` 是指向 `/bin/false` 的链接，退得比壳还快）。
   *
   * `ensureHost` 必须在下一拍就交出「它退了（退出码 1）」，不能把 `exit` 那一句漏掉挂到超时上：
   * 连拉五趟 —— 漏掉监听的那一拍是概率事件，一趟可能碰不到，五趟就把它锁住了；上界是 6 秒而
   * 不是缺省的 30 秒 —— 漏了 `exit` 时很快红，而不是披着「偶发超时」的皮。
   */
  it("子进程拉起后当场退出：立刻拿到「它退了（退出码 1）」，不挂到超时", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    try {
      const paths = pathsFor(dir);
      await withFakeNpx(async () => {
        const startedAt = Date.now();
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const cause = await withArgv1(undefined, () =>
            ensureHost(paths, { range: "^9.8.7" }),
          ).then(
            () => undefined,
            (error: unknown) => error,
          );
          expect(cause).toBeInstanceOf(Error);
          expect((cause as Error).message).toContain("起不来宿主");
          expect((cause as Error).message).toContain("它退了（退出码 1）");
        }
        expect(Date.now() - startedAt).toBeLessThan(5000);
      }, "instant");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 6_000);
});

describe("ensureHost：进度只有「阶段」这一档", () => {
  /**
   * 盘上那一份（给了 `entry`）这一趟不发生下载与安装，所以那两档一档都不许报：报了就是屏幕上
   * 说了一件这一趟没做的事。`connected` 也不在这里 —— 这一层只拉起，连上是调用方的事。
   */
  it("给了 entry：只报 resolving 与 starting（各一次，次序就是走到的那两步）", async () => {
    const stages: string[] = [];
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    try {
      const paths = pathsFor(dir);
      const at = await ensureHost(paths, {
        entry: HOST_ENTRY,
        onStage: (stage) => stages.push(stage),
      });
      launched.push({ dir, paths, at });

      expect(stages).toEqual(["resolving", "starting"]);
      // 进度里没有百分比、没有字节数：这一档只有阶段名，逐格比过就是判据
      expect(stages.every((stage) => /^[a-z]+$/.test(stage))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  /**
   * 宿主本来就在跑：这一趟没有「拉起」这回事，一档都不报 —— 屏幕上不该为一次直连闪一行进度。
   * 这也顺带钉住「connected 归调用方」：这里不报它，界面照样知道连上了。
   */
  it("宿主已经在跑：一档都不报", async () => {
    const first = await launch({ entry: HOST_ENTRY });
    const stages: string[] = [];
    const again = await ensureHost(first.paths, {
      entry: HOST_ENTRY,
      onStage: (stage) => stages.push(stage),
    });

    expect(again.info).toEqual(first.at.info);
    expect(stages).toEqual([]);
  }, 30_000);

  /**
   * 取消：中止之后这一趟以「已取消」失败，而不是「宿主起不来」，也不留下半个子进程。
   * 已经中止的信号在起子进程之前就判得见 —— 那一趟一台都不起。
   */
  it("signal 已经中止：一句「已取消」，一台都不起", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    try {
      const paths = pathsFor(dir);
      const controller = new AbortController();
      controller.abort();

      await expect(
        ensureHost(paths, { entry: HOST_ENTRY, signal: controller.signal }),
      ).rejects.toThrow("已取消拉起宿主");
      expect(readHostFile(paths.hostFile)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
