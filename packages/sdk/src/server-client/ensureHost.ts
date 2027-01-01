import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, watch } from "node:fs";
import { dirname, join } from "node:path";

import { HOST_PACKAGE, UPGRADE_EXIT_CODE } from "../plugins/upgrades/Upgrades.js";
import { readVersionPin } from "../plugins/upgrades/versionPin.js";
import type { Paths } from "../app/App.js";
import { passThrough, type Translator } from "../app/translator/index.js";

import { isProcessAlive, readHostFile, type HostFileInfo } from "./hostFile.js";
import { migratingMarkerFile } from "../app/paths.js";

const HOST_LOG = "app.log";

const ARRIVAL_TIMEOUT_MS = 20_000;

export type HostLaunchStage =
  "resolving" | "downloading" | "installing" | "starting" | "migrating" | "connected";

export interface HostAt {
  readonly info: HostFileInfo;

  readonly logFile: string;

  readonly spawned?: ChildProcess;
}

export interface EnsureHostOptions {
  readonly entry?: string;

  readonly range?: string;

  readonly flags?: readonly string[];

  readonly log?: (line: string) => void;

  readonly onStage?: (stage: HostLaunchStage) => void;

  readonly signal?: AbortSignal;

  readonly t?: Translator;
}

export function hostLogFile(paths: Paths): string {
  return join(paths.logs, HOST_LOG);
}

export async function ensureHost(paths: Paths, options?: EnsureHostOptions): Promise<HostAt> {
  const log = options?.log;
  const t = options?.t ?? passThrough;
  const logFile = hostLogFile(paths);

  const running = await locateRunningHost(paths, options ?? {});
  if (running !== undefined) return { info: running, logFile };

  const first = await launchOnce(paths, options);
  if (first.kind === "ready") return first.at;

  log?.(
    t(
      'The host asked to be replaced by the version pinned on disk (exit code {code}); starting it again: data root "{dataRoot}"',
      {
        code: String(UPGRADE_EXIT_CODE),
        dataRoot: paths.dataRoot,
      },
    ),
  );
  const second = await launchOnce(paths, options);
  if (second.kind === "ready") return second.at;
  throw new Error(
    t(
      'Cannot start the host: the host launched under the data root "{dataRoot}" asked to switch versions again (exit code {code}) but never wrote "{hostFile}"; its output is in "{spawnLog}"',
      {
        dataRoot: paths.dataRoot,
        code: String(UPGRADE_EXIT_CODE),
        hostFile: paths.hostFile,
        spawnLog: logFile,
      },
    ),
  );
}

async function locateRunningHost(
  paths: Paths,
  options: Pick<EnsureHostOptions, "signal" | "t">,
): Promise<HostFileInfo | undefined> {
  const found = readHostFile(paths.hostFile);
  if (found !== undefined && isProcessAlive(found.pid)) return found;

  const holder = lockPidOf(paths.appLockFile);
  if (holder === undefined || !isProcessAlive(holder)) return undefined;
  return await waitForHostFile(paths, { holder, options });
}

export async function runningHost(
  paths: Paths,
  options: Pick<EnsureHostOptions, "signal" | "t"> = {},
): Promise<HostFileInfo | undefined> {
  return await locateRunningHost(paths, options);
}

type LaunchOutcome = { readonly kind: "ready"; readonly at: HostAt } | { readonly kind: "upgrade" };

async function launchOnce(paths: Paths, options: EnsureHostOptions = {}): Promise<LaunchOutcome> {
  const stale = readHostFile(paths.hostFile)?.pid;

  if (options.signal?.aborted === true) throw cancelledError(paths, options.t ?? passThrough);

  options.onStage?.("resolving");
  const child = await startHost(paths, options);
  try {
    const info = await waitForHostFile(paths, { stale, child, options });
    return { kind: "ready", at: { info, logFile: hostLogFile(paths), spawned: child } };
  } catch (cause) {
    if (cause instanceof UpgradeRequested) return { kind: "upgrade" };
    kill(child);
    throw cause;
  }
}

async function startHost(paths: Paths, options: EnsureHostOptions): Promise<ChildProcess> {
  mkdirSync(paths.logs, { recursive: true });
  const t = options.t ?? passThrough;
  const plan = launchPlan(paths, options);
  const output = hostLogFile(paths);
  options.log?.(
    t('Starting the host: {command} {args} (output goes to "{output}")', {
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
    options.onStage?.("downloading");
    options.onStage?.("installing");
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
  options: EnsureHostOptions,
): { command: string; args: readonly string[]; via: "npx" | "local" } {
  const app = ["app", "--ai-zen-dir", paths.dataRoot, ...(options.flags ?? ["--port", "0"])];
  const pin = readVersionPin(paths.versionPinFile);
  if (pin !== undefined) {
    return { command: "npx", args: ["-y", `${HOST_PACKAGE}@${pin.version}`, ...app], via: "npx" };
  }

  if (options.entry !== undefined) {
    return { command: process.execPath, args: [options.entry, ...app], via: "local" };
  }
  if (options.range !== undefined && options.range !== "") {
    return { command: "npx", args: ["-y", `${HOST_PACKAGE}@${options.range}`, ...app], via: "npx" };
  }
  throw new Error(
    (options.t ?? passThrough)(
      "Cannot start the host: no host entry was given and no host version range either",
    ),
  );
}

class UpgradeRequested extends Error {
  constructor() {
    super("the host exited to be replaced by the version it pins");
  }
}

interface WaitForHost {
  readonly stale?: number;
  readonly child?: ChildProcess;
  readonly holder?: number;
  readonly options: EnsureHostOptions;
}

async function waitForHostFile(paths: Paths, wait: WaitForHost): Promise<HostFileInfo> {
  const { stale, child, holder, options } = wait;
  const { log, onStage, signal } = options;
  const t = options.t ?? passThrough;
  if (signal?.aborted === true) throw cancelledError(paths, t);
  const logFile = hostLogFile(paths);
  const directory = dirname(paths.hostFile);

  mkdirSync(directory, { recursive: true });
  log?.(t('Waiting for the host to write "{file}"', { file: paths.hostFile }));

  const wakeup = createWakeup();
  let exited: string | undefined;
  let replacing = false;
  let cancelled = false;
  let migrating = false;
  const stop = (reason: string): void => {
    exited ??= reason;
    wakeup.fire();
  };
  let deadline = Date.now() + ARRIVAL_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => wakeup.fire(), Math.max(0, deadline - Date.now()));
  };
  arm();

  const watcher = watch(directory, () => wakeup.fire());
  watcher.on("error", (cause) =>
    stop(t('watching the directory "{dir}" failed: {why}', { dir: directory, why: cause.message })),
  );
  const markerDirectory = dirname(paths.databaseFile);
  let markerWatcher: ReturnType<typeof watch> | undefined;
  const ensureMarkerWatch = (): void => {
    if (markerWatcher !== undefined) return;
    try {
      markerWatcher = watch(markerDirectory, () => wakeup.fire());
      markerWatcher.on("error", () => {
        markerWatcher?.close();
        markerWatcher = undefined;
        wakeup.fire();
      });
    } catch {
      markerWatcher = undefined;
    }
  };

  const onAbort = (): void => {
    cancelled = true;
    wakeup.fire();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const onExit = (code: number | null, exitSignal: NodeJS.Signals | null): void => {
    if (code === UPGRADE_EXIT_CODE) {
      replacing = true;
      wakeup.fire();
      return;
    }
    stop(
      t("exited ({how})", {
        how: exitSignal === null ? t("exit code {code}", { code: String(code) }) : exitSignal,
      }),
    );
  };
  child?.once("exit", onExit);
  child?.once("error", (cause) =>
    stop(t("the host failed to start: {why}", { why: cause.message })),
  );

  if (child !== undefined && (child.exitCode !== null || child.signalCode !== null))
    onExit(child.exitCode, child.signalCode);

  try {
    for (;;) {
      if (cancelled) throw cancelledError(paths, t);
      const found = readHostFile(paths.hostFile);
      if (found !== undefined && found.pid !== stale && isProcessAlive(found.pid)) {
        onStage?.("starting");
        return found;
      }
      if (replacing) throw new UpgradeRequested();
      ensureMarkerWatch();
      if (migratingPidOf(paths.databaseFile) !== undefined) {
        deadline = Date.now() + ARRIVAL_TIMEOUT_MS;
        arm();
        if (!migrating) {
          migrating = true;
          onStage?.("migrating");
        }
      } else if (migrating) {
        migrating = false;
        onStage?.("starting");
      }
      if (exited !== undefined) {
        throw new Error(
          t(
            'Cannot start the host: the host under the data root "{dataRoot}" {stopped} before writing "{hostFile}"; its output is in "{spawnLog}"',
            {
              dataRoot: paths.dataRoot,
              hostFile: paths.hostFile,
              stopped: exited,
              spawnLog: logFile,
            },
          ),
        );
      }
      if (Date.now() >= deadline) {
        if (holder !== undefined) {
          throw new Error(
            t(
              'Cannot reach the app held by pid {pid}: no discovery file at "{hostFile}" after {ms}ms (see the log: {spawnLog})',
              {
                pid: String(holder),
                ms: String(ARRIVAL_TIMEOUT_MS),
                hostFile: paths.hostFile,
                spawnLog: logFile,
              },
            ),
          );
        }
        throw new Error(
          t(
            'Cannot start the host: the host under the data root "{dataRoot}" did not write "{hostFile}" within {ms}ms; its output is in "{spawnLog}"',
            {
              dataRoot: paths.dataRoot,
              ms: String(ARRIVAL_TIMEOUT_MS),
              hostFile: paths.hostFile,
              spawnLog: logFile,
            },
          ),
        );
      }
      await wakeup.next();
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    watcher.close();
    markerWatcher?.close();
  }
}

function cancelledError(paths: Paths, t: Translator): Error {
  return new Error(
    t(
      'Host start cancelled: the launch under the data root "{dataRoot}" was aborted and no host was started',
      {
        dataRoot: paths.dataRoot,
      },
    ),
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

function pidInJsonFile(file: string): number | undefined {
  let raw: string;
  try {
    raw = readFileSync(file, "utf-8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const { pid } = parsed as { pid?: unknown };
  return typeof pid === "number" ? pid : undefined;
}

function migratingPidOf(databaseFile: string): number | undefined {
  const pid = pidInJsonFile(migratingMarkerFile(databaseFile));
  return pid !== undefined && isProcessAlive(pid) ? pid : undefined;
}

function lockPidOf(lockFile: string): number | undefined {
  return pidInJsonFile(lockFile);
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
