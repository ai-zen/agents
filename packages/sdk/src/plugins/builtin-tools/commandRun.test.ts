/**
 * 「一条命令交给哪一层壳」那一处（Windows 上换成 PowerShell 之后新增的一格）。
 *
 * 为什么单拎出来测：Windows 那一支在这台机器上跑不到，而它拼错的后果是静默的 —— 退出码永远是 0，
 * 或者命令压根交错了壳。所以那一处写成纯函数、平台由调用方给，判据盯的是拼出来的程序与参数。
 *
 * 最后一条真的起一条命令：POSIX 那一支的退出码与 stdout 照旧，改的只是「谁来拿它」。
 */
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
    // 命令原样是脚本的头一段：PS 5.1 那一批别名（`curl` 是 Invoke-WebRequest）由模型自己面对，
    // 这里不改写命令里的任何一个字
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
