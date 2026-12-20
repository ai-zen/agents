import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, watch } from "node:fs";
import { dirname, join } from "node:path";

import { HOST_PACKAGE, UPGRADE_EXIT_CODE } from "../plugins/upgrades/Upgrades.js";
import { readVersionPin } from "../plugins/upgrades/versionPin.js";
import type { HostPaths } from "../app/paths.js";

import { isProcessAlive, readHostFile, type HostFileInfo } from "../server/HostFile.js";

const SPAWN_LOG = "acp-spawn.log";

export type HostLaunchStage = "resolving" | "downloading" | "installing" | "starting" | "connected";

export interface HostAt {
  readonly info: HostFileInfo;

  readonly spawned?: ChildProcess;
}

export interface EnsureHostOptions {
  readonly entry?: string;

  readonly range?: string;

  readonly log?: (line: string) => void;

  readonly onStage?: (stage: HostLaunchStage) => void;

  readonly signal?: AbortSignal;
}

export async function ensureHost(paths: HostPaths, options?: EnsureHostOptions): Promise<HostAt> {
  const log = options?.log;
  const found = readHostFile(paths.hostFile);
  if (found !== undefined && isProcessAlive(found.pid)) return { info: found };

  const first = await launchOnce(paths, options);
  if (first.kind === "ready") return first.at;

  log?.(
    `宿主请求按磁盘上记录的版本更换后重启（退出码 ${String(UPGRADE_EXIT_CODE)}），将重新启动：数据根「${paths.dataRoot}」`,
  );
  const second = await launchOnce(paths, options);
  if (second.kind === "ready") return second.at;
  throw new Error(
    `无法启动宿主：数据根「${paths.dataRoot}」上新拉起的宿主再次请求更换版本（退出码 ${String(UPGRADE_EXIT_CODE)}），` +
      `但未生成「${paths.hostFile}」；其输出见「${join(paths.logs, SPAWN_LOG)}」`,
  );
}

type LaunchOutcome = { readonly kind: "ready"; readonly at: HostAt } | { readonly kind: "upgrade" };

async function launchOnce(
  paths: HostPaths,
  options: EnsureHostOptions = {},
): Promise<LaunchOutcome> {
  const { entry, log, onStage, signal, range } = options;

  const stale = readHostFile(paths.hostFile)?.pid;

  if (signal?.aborted === true) throw cancelledError(paths);

  onStage?.("resolving");
  const child = await startHost(paths, entry, range, { log, onStage, signal });
  try {
    const info = await waitForHostFile(paths, child, stale, options);
    return { kind: "ready", at: { info, spawned: child } };
  } catch (cause) {
    if (cause instanceof UpgradeRequested) return { kind: "upgrade" };
    kill(child);
    throw cause;
  }
}

async function startHost(
  paths: HostPaths,
  entry: string | undefined,
  range: string | undefined,
  hooks: Pick<EnsureHostOptions, "log" | "onStage" | "signal">,
): Promise<ChildProcess> {
  mkdirSync(paths.logs, { recursive: true });
  const plan = launchPlan(paths, entry, range);
  const output = join(paths.logs, SPAWN_LOG);
  hooks.log?.(`正在启动宿主：${plan.command} ${plan.args.join(" ")}（输出位于「${output}」）`);

  const fd = openSync(output, "a");
  const launch = spawnPlanOf(plan.command, plan.args);
  const child = spawn(launch.command, launch.args, {
    detached: true,
    stdio: ["ignore", fd, fd],
    windowsVerbatimArguments: launch.windowsVerbatimArguments,
  });

  closeSync(fd);

  if (plan.via === "npx") {
    hooks.onStage?.("downloading");
    hooks.onStage?.("installing");
  }
  return child;
}

export interface SpawnPlan {
  readonly command: string;

  readonly args: readonly string[];

  readonly windowsVerbatimArguments: boolean;
}

export function quoteWindowsArg(arg: string): string {
  if (arg === "") return '""';
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === "\\") {
      backslashes++;
      continue;
    }
    if (ch === '"') {
      out += "\\".repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
      continue;
    }
    if (backslashes > 0) {
      out += "\\".repeat(backslashes);
      backslashes = 0;
    }
    out += ch;
  }
  if (backslashes > 0) out += "\\".repeat(backslashes * 2);
  return out + '"';
}

// Windows 上 shell:true 不会给 command 加引号，带空格的 execPath（C:\\Program Files\\…）会被截成 C:\\Program；这里自己拼引号再交给 cmd.exe。
export function spawnPlanOf(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): SpawnPlan {
  if (platform !== "win32") return { command, args, windowsVerbatimArguments: false };
  const line = [command, ...args].map(quoteWindowsArg).join(" ");
  return {
    command: process.env.ComSpec ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

function launchPlan(
  paths: HostPaths,
  entry: string | undefined,
  range: string | undefined,
): { command: string; args: readonly string[]; via: "npx" | "local" } {
  const app = ["app", "--ai-zen-dir", paths.dataRoot, "--port", "0"];
  const pin = readVersionPin(paths.versionPinFile);
  if (pin !== undefined) {
    return { command: "npx", args: ["-y", `${HOST_PACKAGE}@${pin.version}`, ...app], via: "npx" };
  }

  const script = entry ?? process.argv[1];
  if (script !== undefined) {
    return { command: process.execPath, args: [script, ...app], via: "local" };
  }
  if (range !== undefined && range !== "") {
    return { command: "npx", args: ["-y", `${HOST_PACKAGE}@${range}`, ...app], via: "npx" };
  }
  throw new Error(
    "无法启动宿主：当前进程不是通过脚本启动的，无法重新执行，且未提供宿主版本范围（range）",
  );
}

class UpgradeRequested extends Error {
  constructor() {
    super("the host exited to be replaced by the version its pin asks for");
  }
}

async function waitForHostFile(
  paths: HostPaths,
  child: ChildProcess,
  stale: number | undefined,
  options: EnsureHostOptions = {},
): Promise<HostFileInfo> {
  const { log, onStage, signal } = options;
  const directory = dirname(paths.hostFile);

  mkdirSync(directory, { recursive: true });
  log?.(`等待宿主生成「${paths.hostFile}」`);

  const wakeup = createWakeup();
  let stopped: string | undefined;
  let replacing = false;
  let cancelled = false;
  const stop = (reason: string): void => {
    stopped ??= reason;
    wakeup.fire();
  };

  const watcher = watch(directory, () => wakeup.fire());
  watcher.on("error", (cause) => stop(`监听目录「${directory}」失败：${cause.message}`));

  const onAbort = (): void => {
    cancelled = true;
    wakeup.fire();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (code === UPGRADE_EXIT_CODE) {
      replacing = true;
      wakeup.fire();
      return;
    }
    stop(`宿主已退出（${signal ?? `退出码 ${String(code)}`}）`);
  };
  child.once("exit", onExit);
  child.once("error", (cause) => stop(`宿主启动失败：${cause.message}`));

  if (child.exitCode !== null || child.signalCode !== null)
    onExit(child.exitCode, child.signalCode);

  try {
    for (;;) {
      if (cancelled) throw cancelledError(paths);
      const found = readHostFile(paths.hostFile);
      if (found !== undefined && found.pid !== stale) {
        onStage?.("starting");
        return found;
      }
      if (replacing) throw new UpgradeRequested();
      if (stopped !== undefined) {
        throw new Error(
          `无法启动宿主：数据根「${paths.dataRoot}」上的宿主在写入「${paths.hostFile}」之前${stopped}；` +
            `其输出位于「${join(paths.logs, SPAWN_LOG)}」`,
        );
      }
      await wakeup.next();
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    watcher.close();
  }
}

function cancelledError(paths: HostPaths): Error {
  return new Error(`已取消启动宿主：数据根「${paths.dataRoot}」上的启动过程被中止，宿主未启动`);
}

function kill(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGTERM");
      return;
    } catch {}
  }
  try {
    child.kill("SIGTERM");
  } catch {}
}

function createWakeup(): { next(): Promise<void>; fire(): void } {
  let waiting: (() => void) | undefined;
  let fired = false;
  return {
    next(): Promise<void> {
      if (fired) {
        fired = false;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waiting = resolve;
      });
    },
    fire(): void {
      const once = waiting;
      waiting = undefined;
      if (once === undefined) fired = true;
      else once();
    },
  };
}
