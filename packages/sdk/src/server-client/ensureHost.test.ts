import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { migratingMarkerFile, pathsFor } from "../app/paths.js";
import type { Paths } from "../app/App.js";
import { localToken } from "../plugins/credentials/local.js";
import { isProcessAlive, readHostFile, writeHostFile } from "./hostFile.js";
import type { HostAt } from "./ensureHost.js";
import { ensureHost, quoteWindowsArg, spawnPlanOf } from "./ensureHost.js";
import { connectHost } from "./hostClient.js";

const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

const launched: { readonly dir: string; readonly paths: Paths; readonly at: HostAt }[] = [];

afterEach(async () => {
  for (const one of launched.splice(0)) {
    await stopHost(one.at.info.pid);
    await rm(one.dir, { recursive: true, force: true });
  }
});

async function launch(options?: { entry?: string; flags?: readonly string[] }): Promise<{
  dir: string;
  paths: Paths;
  at: HostAt;
}> {
  const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
  const paths = pathsFor(dir);
  const at = await ensureHost(paths, options);
  launched.push({ dir, paths, at });
  return { dir, paths, at };
}

async function stopHost(pid: number): Promise<void> {
  if (!isProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  try {
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 收尾退出`, 10_000);
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 被 SIGKILL 收掉`, 10_000);
  }
}

async function waitFor(probe: () => boolean, what: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等「${what}」超时（${String(timeoutMs)}ms）`);
}

describe("ensureHost：拉起的到底是哪一份", () => {
  it("给了 entry：起的是那一份，与本进程的 argv[1] 无关", async () => {
    const { dir, paths, at } = await launch({ entry: HOST_ENTRY });

    expect(at.spawned?.spawnargs).toEqual([
      process.execPath,
      HOST_ENTRY,
      "app",
      "--ai-zen-dir",
      dir,
      "--port",
      "0",
    ]);

    expect(process.argv[1]).not.toBe(HOST_ENTRY);
    expect(at.spawned?.spawnargs).not.toContain(process.argv[1]);

    expect(at.info.pid).toBe(at.spawned?.pid);
    expect(at.info.dataRoot).toBe(dir);
    expect(at.info.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/);
    expect(at.info.version).not.toBe("");
    expect(at.info.started_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
    expect(readHostFile(paths.hostFile)).toEqual(at.info);
    expect(isProcessAlive(at.info.pid)).toBe(true);
    expect(at.logFile).toBe(join(paths.logs, "app.log"));

    const { client, socket } = await connectHost(at.info.url, {
      token: localToken(paths.tokenFile),
    });
    try {
      await expect(client.host.initialize.query()).resolves.toHaveProperty("protocolVersion", 1);
    } finally {
      await socket.close();
    }
  }, 30_000);

  it("给了 flags：起的是那一份，app 收到的参数就是这些，且不再带上缺省的 --port 0", async () => {
    const { paths, at } = await launch({
      entry: HOST_ENTRY,
      flags: ["--port", "0", "--host", "127.0.0.1"],
    });

    expect(at.spawned?.spawnargs).toEqual([
      process.execPath,
      HOST_ENTRY,
      "app",
      "--ai-zen-dir",
      paths.dataRoot,
      "--port",
      "0",
      "--host",
      "127.0.0.1",
    ]);
  }, 30_000);

  it("两样都没有：说清「没有能再跑一遍的东西」，一台也不起", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    try {
      const paths = pathsFor(dir);
      await expect(ensureHost(paths)).rejects.toThrow(
        "no host entry was given and no host version range either",
      );

      expect(readHostFile(paths.hostFile)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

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

describe("ensureHost：本地没有那一份时按版本范围去 npx", () => {
  it("没有 pin、没有本地一份、给了范围：拉的是 @ai-zen/agents-host@<范围>", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    try {
      const paths = pathsFor(dir);

      await withFakeNpx(async ({ marker }) => {
        await expect(ensureHost(paths, { range: "^9.8.7" })).rejects.toThrow(
          "Cannot start the host",
        );
        const lines = (await readFile(marker, "utf8")).trim().split("\n");
        expect(lines.slice(0, 2)).toEqual(["-y", "@ai-zen/agents-host@^9.8.7"]);
        expect(lines).toContain("app");
        expect(lines).toContain(dir);
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("子进程拉起后当场退出：立刻拿到「它退了（退出码 1）」，不挂到超时", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    try {
      const paths = pathsFor(dir);
      await withFakeNpx(async () => {
        const started_at = Date.now();
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const cause = await ensureHost(paths, { range: "^9.8.7" }).then(
            () => undefined,
            (error: unknown) => error,
          );
          expect(cause).toBeInstanceOf(Error);
          expect((cause as Error).message).toContain("Cannot start the host");
          expect((cause as Error).message).toContain("exited (exit code 1)");
        }
        expect(Date.now() - started_at).toBeLessThan(5000);
      }, "instant");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 6_000);
});

describe("ensureHost：进度只有「阶段」这一档", () => {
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

      expect(stages.every((stage) => /^[a-z]+$/.test(stage))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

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

  it("signal 已经中止：一句「已取消」，一台都不起", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    try {
      const paths = pathsFor(dir);
      const controller = new AbortController();
      controller.abort();

      await expect(
        ensureHost(paths, { entry: HOST_ENTRY, signal: controller.signal }),
      ).rejects.toThrow("Host start cancelled");
      expect(readHostFile(paths.hostFile)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("Windows 上的拉起命令行", () => {
  it("带空格的 exe、脚本与数据根路径都各自加引号，整体经 cmd.exe /d /s /c 传", () => {
    const plan = spawnPlanOf(
      "C:\\Program Files\\nodejs\\node.exe",
      ["C:\\my scripts\\cli.js", "app", "--ai-zen-dir", "C:\\data root", "--port", "0"],
      "win32",
    );
    expect(plan.windowsVerbatimArguments).toBe(true);
    expect(plan.command.toLowerCase()).toContain("cmd");
    expect(plan.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(plan.args[3]).toBe(
      '""C:\\Program Files\\nodejs\\node.exe" "C:\\my scripts\\cli.js" "app" "--ai-zen-dir" "C:\\data root" "--port" "0""',
    );
  });

  it("裸命令 npx 不加引号（加了 .cmd 的 %~dp0 会变成当前目录），参数照旧引号", () => {
    const plan = spawnPlanOf("npx", ["-y", "@ai-zen/agents-host@2.0.0-alpha.13", "app"], "win32");
    expect(plan.args[3]).toBe('"npx "-y" "@ai-zen/agents-host@2.0.0-alpha.13" "app""');
  });

  it("非 Windows 原样交命令与参数，不包 shell", () => {
    const plan = spawnPlanOf("/usr/bin/node", ["/tmp/cli.js", "app"], "linux");
    expect(plan).toEqual({
      command: "/usr/bin/node",
      args: ["/tmp/cli.js", "app"],
      windowsVerbatimArguments: false,
    });
  });

  it("参数里的双引号与结尾反斜杠按 Windows 规则转义", () => {
    expect(quoteWindowsArg('a"b')).toBe('"a\\"b"');
    expect(quoteWindowsArg("C:\\dir\\")).toBe('"C:\\dir\\\\"');
    expect(quoteWindowsArg("")).toBe('""');
  });
});

describe("ensureHost：宿主在迁移数据", () => {
  it("看到迁移标记就把阶段报成 migrating，标记撤掉后回到 starting 并接上", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-ensure-host-"));
    const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    try {
      const paths = pathsFor(dir);
      mkdirSync(join(paths.generationDir, "run"), { recursive: true });
      writeFileSync(paths.appLockFile, JSON.stringify({ pid: holder.pid }));
      writeFileSync(
        migratingMarkerFile(paths.databaseFile),
        JSON.stringify({ pid: holder.pid, from: 8, to: 9 }),
      );

      const stages: string[] = [];
      const waiting = ensureHost(paths, { onStage: (stage) => stages.push(stage) });
      await waitFor(() => stages.includes("migrating"), "阶段报 migrating", 5_000);

      rmSync(migratingMarkerFile(paths.databaseFile), { force: true });
      writeHostFile(paths.hostFile, {
        pid: holder.pid ?? 0,
        url: "ws://127.0.0.1:1",
        version: "2.0.0",
        dataRoot: dir,
        started_at: new Date().toISOString(),
      });

      const at = await waiting;
      expect(at.info.pid).toBe(holder.pid);
      expect(stages).toEqual(["migrating", "starting"]);
    } finally {
      holder.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
