import { spawn, type ChildProcess } from "node:child_process";

import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";

export const KEEP_AWAKE_SETTING = "keep_awake";

export const keepAwakeSetting = {
  key: KEEP_AWAKE_SETTING,
  type: "boolean",
  default: true,
  title: "防止系统睡眠",
  label: "有启用的定时任务时阻止系统进入空闲睡眠（屏幕照常可关）；关闭后完全交给系统电源设置",
} as const;

export interface AwakeCommand {
  readonly command: string;
  readonly args: readonly string[];
  /** 以独立进程组拉起（释放时整组杀掉，连带包装脚本）。 */
  readonly detached: boolean;
}

// 只声明「系统别睡」，不声明「显示器别关」：ES_SYSTEM_REQUIRED = 1，ES_CONTINUOUS = 0x80000000
const WINDOWS_FLAGS = 0x80000001;

export function keepAwakeCommand(
  platform: NodeJS.Platform,
  hostPid: number,
): AwakeCommand | undefined {
  if (platform === "linux") {
    // 宿主没了（被强杀）时 sh 也会在几秒内退出，防睡眠声明随之释放
    return {
      command: "systemd-inhibit",
      args: [
        "--what=sleep",
        "--who=ai-zen",
        "--why=定时任务待触发",
        "--mode=block",
        "sh",
        "-c",
        `while kill -0 ${hostPid} 2>/dev/null; do sleep 5; done`,
      ],
      detached: true,
    };
  }
  if (platform === "darwin") {
    return {
      command: "caffeinate",
      args: ["-i", "-w", String(hostPid)],
      detached: false,
    };
  }
  if (platform === "win32") {
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", windowsScript(hostPid)],
      detached: false,
    };
  }
  return undefined;
}

function windowsScript(hostPid: number): string {
  return [
    "Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class Awake { [DllImport(\"kernel32.dll\", SetLastError = true)] public static extern uint SetThreadExecutionState(uint flags); }';",
    `if ([Awake]::SetThreadExecutionState(${WINDOWS_FLAGS}) -eq 0) { exit 1 };`,
    `while (Get-Process -Id ${hostPid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 30 }`,
  ].join(" ");
}

export class KeepAwake {
  private child: ChildProcess | undefined;

  constructor(
    private readonly log: Log,
    private readonly t: Translator,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly hostPid: number = process.pid,
  ) {}

  hold(active: boolean): void {
    if (!active) {
      this.release();
      return;
    }
    if (this.child !== undefined) return;
    const awake = keepAwakeCommand(this.platform, this.hostPid);
    if (awake === undefined) return;
    let child: ChildProcess;
    try {
      child = spawn(awake.command, [...awake.args], {
        stdio: "ignore",
        windowsHide: true,
        detached: awake.detached,
      });
    } catch (cause) {
      this.log.info(
        this.t("无法防止系统睡眠（启动「{command}」失败：{why}）", {
          command: awake.command,
          why: cause instanceof Error ? cause.message : String(cause),
        }),
      );
      return;
    }
    this.child = child;
    child.on("error", (cause: Error) => {
      if (this.child === child) this.child = undefined;
      this.log.info(
        this.t("无法防止系统睡眠（启动「{command}」失败：{why}）", {
          command: awake.command,
          why: cause.message,
        }),
      );
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = undefined;
      if (code === 0 || signal !== null) return;
      this.log.info(
        this.t("防止系统睡眠的「{command}」退出了（退出码 {code}）", {
          command: awake.command,
          code: String(code),
        }),
      );
    });
    this.log.info(this.t("已防止系统进入空闲睡眠（定时任务待触发；屏幕照常可关）"));
  }

  release(): void {
    const child = this.child;
    this.child = undefined;
    if (child === undefined || child.pid === undefined) return;
    if (this.platform === "linux") {
      try {
        process.kill(-child.pid, "SIGTERM");
        return;
      } catch {}
    }
    child.kill();
  }
}
