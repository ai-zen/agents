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
