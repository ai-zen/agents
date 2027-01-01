import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runCommand, shellPlan } from "./commandRun.js";

describe("命令交给哪一层壳", () => {
  it("POSIX 那一支交给 /bin/sh -c，命令原样带过去、一个字节都不再包", () => {
    const plan = shellPlan("echo '$HOME' | wc -c", "linux");

    expect(plan.file).toBe("/bin/sh");
    expect(plan.args).toEqual(["-c", "echo '$HOME' | wc -c"]);
  });

  it("Windows 那一支交给 powershell.exe -NoProfile -NonInteractive -Command，不经 cmd", () => {
    const plan = shellPlan("Get-ChildItem -Name", "win32");

    expect(plan.file).toBe("powershell.exe");
    expect(plan.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);

    expect(plan.args[3]?.split("\n")[0]).toBe("Get-ChildItem -Name");
  });

  it("Windows 那一支的脚本末尾把 $LASTEXITCODE 交给进程退出码：原生命令失败时 PowerShell 自己回 0", () => {
    const script = shellPlan("git status", "win32").args[3];

    expect(script).toContain("$LASTEXITCODE");
    expect(script?.split("\n").at(-1)).toBe("if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }");
  });
});

describe("起一条命令", () => {
  it("退出码与 stdout 逐字交回：exit 7 就是 7，不折成 0 也不折成 true", async () => {
    const { result } = runCommand({
      command: "printf hi; exit 7",
      cwd: process.cwd(),
      timeoutMs: 10_000,
    });
    const settled = await result;

    expect(settled.stdout).toBe("hi");
    expect(settled.exitCode).toBe(7);
    expect(settled.killed).toBe(false);
  });
});

const windows = process.platform === "win32";

async function waitFor(what: string, check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  while (!check()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(windows)("中途结束一条命令", () => {
  it("取消：整个进程组被结束，之前产生的输出随结果交回", async () => {
    const dir = await mkdtemp(join(tmpdir(), "command-run-"));
    const pidFile = join(dir, "child.pid");
    const controller = new AbortController();
    const { result } = runCommand({
      command: `printf before; sleep 30 & echo $! > "${pidFile}"; wait`,
      cwd: dir,
      signal: controller.signal,
    });

    await waitFor("a grandchild pid", () => existsSync(pidFile));
    const pid = Number((await readFile(pidFile, "utf-8")).trim());
    expect(alive(pid)).toBe(true);

    controller.abort();
    const settled = await result;

    expect(settled.terminated).toBe("aborted");
    expect(settled.killed).toBe(true);
    expect(settled.stdout).toBe("before");
    expect(settled.stderr).toBe("");
    await waitFor("the grandchild to be gone", () => !alive(pid));
  });

  it("超时：先送 SIGTERM，命令自己收尾退出时结果带它的输出，不会被后来居上的 SIGKILL 判成别的", async () => {
    const { result } = runCommand({
      command: "trap 'printf got-term; exit 0' TERM; sleep 30",
      cwd: process.cwd(),
      timeoutMs: 200,
    });
    const settled = await result;

    expect(settled.terminated).toBe("timeout");
    expect(settled.killed).toBe(true);
    expect(settled.stdout).toBe("got-term");
    expect(settled.exitCode).toBe(0);
  }, 10_000);

  it("取消之后到达的超时不改写已定的结局", async () => {
    const controller = new AbortController();
    const { result } = runCommand({
      command: "sleep 30",
      cwd: process.cwd(),
      timeoutMs: 300,
      signal: controller.signal,
    });

    controller.abort();
    const settled = await result;

    expect(settled.terminated).toBe("aborted");
  });
});
