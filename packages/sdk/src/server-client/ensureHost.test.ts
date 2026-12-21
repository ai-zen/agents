import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { pathsFor } from "../app/paths.js";
import type { Paths } from "../app/App.js";
import { localToken } from "../modules/credential/local.js";
import { isProcessAlive, readHostFile } from "../server/HostFile.js";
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

async function launch(options?: { entry?: string }): Promise<{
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
    expect(at.info.startedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
    expect(readHostFile(paths.hostFile)).toEqual(at.info);
    expect(isProcessAlive(at.info.pid)).toBe(true);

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
        "当前进程不是通过脚本启动的，无法重新执行",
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
        await expect(
          withArgv1(undefined, () => ensureHost(paths, { range: "^9.8.7" })),
        ).rejects.toThrow("无法启动宿主");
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
        const startedAt = Date.now();
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const cause = await withArgv1(undefined, () =>
            ensureHost(paths, { range: "^9.8.7" }),
          ).then(
            () => undefined,
            (error: unknown) => error,
          );
          expect(cause).toBeInstanceOf(Error);
          expect((cause as Error).message).toContain("无法启动宿主");
          expect((cause as Error).message).toContain("宿主已退出（退出码 1）");
        }
        expect(Date.now() - startedAt).toBeLessThan(5000);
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
      ).rejects.toThrow("已取消启动宿主");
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

  it("npx 那条路同样带引号（.cmd 经 cmd.exe 才跑得起来）", () => {
    const plan = spawnPlanOf("npx", ["-y", "@ai-zen/agents-host@2.0.0-alpha.13", "app"], "win32");
    expect(plan.args[3]).toBe('""npx" "-y" "@ai-zen/agents-host@2.0.0-alpha.13" "app""');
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
