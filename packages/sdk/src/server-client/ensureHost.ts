import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, watch } from "node:fs";
import { dirname, join } from "node:path";

import { HOST_PACKAGE, UPGRADE_EXIT_CODE } from "../plugins/upgrades/Upgrades.js";
import { readVersionPin } from "../plugins/upgrades/versionPin.js";
import type { Paths } from "../app/App.js";
import { passThrough, type Translator } from "../app/translator/index.js";

import { isProcessAlive, readHostFile, type HostFileInfo } from "./hostFile.js";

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

  readonly t?: Translator;
}

export async function ensureHost(paths: Paths, options?: EnsureHostOptions): Promise<HostAt> {
  const log = options?.log;
  const t = options?.t ?? passThrough;
  const found = readHostFile(paths.hostFile);
  if (found !== undefined && isProcessAlive(found.pid)) return { info: found };

  const first = await launchOnce(paths, options);
  if (first.kind === "ready") return first.at;

  log?.(
    t("宿主请求按磁盘上记录的版本更换后重启（退出码 {code}），将重新启动：数据根「{dataRoot}」", {
      code: String(UPGRADE_EXIT_CODE),
      dataRoot: paths.dataRoot,
    }),
  );
  const second = await launchOnce(paths, options);
  if (second.kind === "ready") return second.at;
  throw new Error(
    t(
      "无法启动宿主：数据根「{dataRoot}」上新拉起的宿主再次请求更换版本（退出码 {code}），但未生成「{hostFile}」；其输出见「{spawnLog}」",
      {
        dataRoot: paths.dataRoot,
        code: String(UPGRADE_EXIT_CODE),
        hostFile: paths.hostFile,
        spawnLog: join(paths.logs, SPAWN_LOG),
      },
    ),
  );
}

type LaunchOutcome = { readonly kind: "ready"; readonly at: HostAt } | { readonly kind: "upgrade" };

async function launchOnce(paths: Paths, options: EnsureHostOptions = {}): Promise<LaunchOutcome> {
  const { entry, log, onStage, signal, range } = options;

  const stale = readHostFile(paths.hostFile)?.pid;

  if (signal?.aborted === true) throw cancelledError(paths, options.t ?? passThrough);

  onStage?.("resolving");
  const child = await startHost(paths, entry, range, {
    log,
    onStage,
    signal,
    ...(options.t === undefined ? {} : { t: options.t }),
  });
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
  paths: Paths,
  entry: string | undefined,
  range: string | undefined,
  hooks: Pick<EnsureHostOptions, "log" | "onStage" | "signal" | "t">,
): Promise<ChildProcess> {
  mkdirSync(paths.logs, { recursive: true });
  const t = hooks.t ?? passThrough;
  const plan = launchPlan(paths, entry, range, t);
  const output = join(paths.logs, SPAWN_LOG);
  hooks.log?.(
    t("正在启动宿主：{command} {args}（输出位于「{output}」）", {
      command: plan.command,
      args: plan.args.join(" "),
      output,
    }),
  );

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

// Windows 上 shell:true 不会给 command 加引号，带空格的 execPath（C:\Program Files\…）会被截成 C:\Program；这里自己拼引号再交给 cmd.exe。
// 裸命令（npx）不能加引号：cmd 按引号裸名调 .cmd 时 %~dp0 变成当前目录，npx.cmd 会去找当前目录下的 node_modules\npm\bin\npm-prefix.js。
export function spawnPlanOf(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): SpawnPlan {
  if (platform !== "win32") return { command, args, windowsVerbatimArguments: false };
  const head = /[\s"&|<>^()]/.test(command) ? quoteWindowsArg(command) : command;
  const line = [head, ...args.map(quoteWindowsArg)].join(" ");
  return {
    command: process.env.ComSpec ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

function launchPlan(
  paths: Paths,
  entry: string | undefined,
  range: string | undefined,
  t: Translator,
): { command: string; args: readonly string[]; via: "npx" | "local" } {
  const app = ["app", "--ai-zen-dir", paths.dataRoot, "--port", "0"];
  const pin = readVersionPin(paths.versionPinFile);
  if (pin !== undefined) {
    return { command: "npx", args: ["-y", `${HOST_PACKAGE}@${pin.version}`, ...app], via: "npx" };
  }

  if (entry !== undefined) {
    return { command: process.execPath, args: [entry, ...app], via: "local" };
  }
  if (range !== undefined && range !== "") {
    return { command: "npx", args: ["-y", `${HOST_PACKAGE}@${range}`, ...app], via: "npx" };
  }
  throw new Error(t("无法启动宿主：没有给宿主入口，也没有提供宿主版本范围（range）"));
}

class UpgradeRequested extends Error {
  constructor() {
    super("the host exited to be replaced by the version it pins");
  }
}

async function waitForHostFile(
  paths: Paths,
  child: ChildProcess,
  stale: number | undefined,
  options: EnsureHostOptions = {},
): Promise<HostFileInfo> {
  const { log, onStage, signal } = options;
  const t = options.t ?? passThrough;
  const directory = dirname(paths.hostFile);

  mkdirSync(directory, { recursive: true });
  log?.(t("等待宿主生成「{file}」", { file: paths.hostFile }));

  const wakeup = createWakeup();
  let stopped: string | undefined;
  let replacing = false;
  let cancelled = false;
  const stop = (reason: string): void => {
    stopped ??= reason;
    wakeup.fire();
  };

  const watcher = watch(directory, () => wakeup.fire());
  watcher.on("error", (cause) =>
    stop(t("监听目录「{dir}」失败：{why}", { dir: directory, why: cause.message })),
  );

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
    stop(
      t("已退出（{how}）", {
        how: signal === null ? t("退出码 {code}", { code: String(code) }) : signal,
      }),
    );
  };
  child.once("exit", onExit);
  child.once("error", (cause) => stop(t("宿主启动失败：{why}", { why: cause.message })));

  if (child.exitCode !== null || child.signalCode !== null)
    onExit(child.exitCode, child.signalCode);

  try {
    for (;;) {
      if (cancelled) throw cancelledError(paths, t);
      const found = readHostFile(paths.hostFile);
      if (found !== undefined && found.pid !== stale) {
        onStage?.("starting");
        return found;
      }
      if (replacing) throw new UpgradeRequested();
      if (stopped !== undefined) {
        throw new Error(
          t(
            "无法启动宿主：数据根「{dataRoot}」上的宿主在写入「{hostFile}」之前{stopped}；其输出位于「{spawnLog}」",
            {
              dataRoot: paths.dataRoot,
              hostFile: paths.hostFile,
              stopped,
              spawnLog: join(paths.logs, SPAWN_LOG),
            },
          ),
        );
      }
      await wakeup.next();
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    watcher.close();
  }
}

function cancelledError(paths: Paths, t: Translator): Error {
  return new Error(
    t("已取消启动宿主：数据根「{dataRoot}」上的启动过程被中止，宿主未启动", {
      dataRoot: paths.dataRoot,
    }),
  );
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
