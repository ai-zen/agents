/**
 * 「确保这一份数据根上的 App 在跑」：在就交回它的地址，不在就 spawn 一台 detached 的、等它把发现文件
 * 写出来再交回。
 *
 * 为什么启动器不自己当那一台 App：`agents-host <cmd>` 是一次性的命令行 —— 编辑器关掉、Ctrl-C、被
 * `kill -9` 都不该带走这一份数据根上的活物（活着的会话、它们正跑着的那一轮、还有别的编辑器挂着的
 * 那几条 ACP 连接）。所以 App 有自己的进程组（`detached`）、自己的日志文件、不继承启动器的 stdio：
 * 启动器退场或者被杀，它照旧活着。
 *
 * 判活只有一处：`<数据根>/v2/run/app.lock` 里那一格 `pid` 加 `isProcessAlive`。那一份文件是「这一份
 * 数据根的 App 是谁」的占位（一个数据根只许一台，`app/AppLock.ts`）。**陈旧锁不在这里清**：下一个起的
 * App 自己接管它；启动器碰它，就等于两个进程各按各的判据说同一件事。
 *
 * 锁在、进程活着、发现文件还不在，是「刚起来、还没绑上端口」：等它一会儿 —— 不等就退的话，紧跟着的
 * 那一条命令会报「连不上」，而那一台只是还没来得及写完。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk/host";
import { isProcessAlive, readHostFile } from "@ai-zen/agents-sdk/server";

/** 等发现文件的上界：冷启一台 App 要开库、播种、读配置与定义，真机上是几百毫秒 */
const ARRIVAL_TIMEOUT_MS = 20_000;
/** 那一台已经在起的时候，多久看一次 */
const ARRIVAL_STEP_MS = 25;

/** 这一份数据根上那一台 App */
export interface RunningApp {
  /** 客户端连的那条地址（发现文件上那一格） */
  readonly url: string;
  readonly pid: number;
  /** App 自己那一份日志（启动器把它 spawn 起来时重定向到的那一份） */
  readonly logFile: string;
}

export interface EnsuredApp extends RunningApp {
  /** 这一趟拉起来的（`false` 是本来就在跑） */
  readonly started: boolean;
}

/** 这一份数据根上那一台 App 的日志：启动器不继承 stdio，那一台的 stderr 就是这个文件 */
export function appLogFile(dataRoot: string): string {
  return join(pathsFor(dataRoot).logs, "app.log");
}

/**
 * 此刻有没有一台 App 在跑：`app.lock` 里那个 pid 活着，就等它把发现文件写出来（本就在的就立刻交回）。
 *
 * 没有（没有锁、或者那个 pid 已经走了）就是 `undefined` —— 那一份陈旧的锁留给下一个起来的 App 接管。
 */
export async function runningApp(dataRoot: string): Promise<RunningApp | undefined> {
  const paths = pathsFor(dataRoot);
  const holder = lockPidOf(paths.appLockFile);
  if (holder === undefined || !isProcessAlive(holder)) return undefined;
  const found = await arrival(paths.hostFile, appLogFile(dataRoot), holder, undefined);
  return { url: found.url, pid: found.pid, logFile: appLogFile(dataRoot) };
}

/**
 * 确保它在跑：本就在就交回它（`started: false`），不在就拉起一台（`started: true`）。
 *
 * `flags` 是这一趟要转给 App 的那几格命令行（`serve` 的 `--port` / `--public` / `--relay*` 那一串）；
 * 那条命令没给的格不在这里补 —— App 有它自己那份缺省。
 *
 * 这里会出什么错：拉不起来、或者起来了却不写发现文件，都在这一格抛，句子点名日志在哪儿 ——
 * App 自己那一句错话写进的是那份日志，启动器手上没有它。
 */
export async function ensureApp(dataRoot: string, flags: readonly string[]): Promise<EnsuredApp> {
  const already = await runningApp(dataRoot);
  if (already !== undefined) return { ...already, started: false };

  const paths = pathsFor(dataRoot);
  const logFile = appLogFile(dataRoot);
  mkdirSync(paths.logs, { recursive: true });
  const entry = process.argv[1];
  if (entry === undefined) {
    throw new Error("Cannot start the app: this process has no argv[1] to run again");
  }
  // 日志走 `app.log`（App 那一侧写的是 stderr）：和启动器的 stdio 不共用一根管子，它的输出才会留在盘上
  const sink = openSync(logFile, "a");
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, [entry, "app", "--ai-zen-dir", dataRoot, ...flags], {
      detached: true,
      stdio: ["ignore", sink, sink],
    });
  } finally {
    // 父进程这一份 fd 交出去了：关掉它，子进程手上那一份照旧
    closeSync(sink);
  }
  let exited: number | null | undefined;
  child.once("exit", (code) => {
    exited = code;
  });
  // 不等它：启动器退场之后这一台要照旧活着
  child.unref();

  const found = await arrival(paths.hostFile, logFile, undefined, () => exited);
  return { url: found.url, pid: found.pid, logFile, started: true };
}

/**
 * 等发现文件出现。`holder` 给了就是「那一台已经在起」：只等，不看谁退没退；没给就是「这一趟拉起来的」，
 * 那就要一边看它退没退 —— 它当场退了（端口被占、库打不开）时，光等发现文件会等满一个上界才说一句
 * 不相干的话。
 */
async function arrival(
  hostFile: string,
  logFile: string,
  holder: number | undefined,
  exited: (() => number | null | undefined) | undefined,
): Promise<{ url: string; pid: number }> {
  const deadline = Date.now() + ARRIVAL_TIMEOUT_MS;
  for (;;) {
    const found = readHostFile(hostFile);
    if (found !== undefined && isProcessAlive(found.pid)) {
      return { url: found.url, pid: found.pid };
    }
    const code = exited?.();
    if (code !== undefined) {
      throw new Error(
        `Cannot start the app: it exited with ${String(code)} before writing a discovery file (see the log: ${logFile})`,
      );
    }
    if (Date.now() >= deadline) {
      const who =
        holder === undefined
          ? "the app this command started"
          : `the app held by pid ${String(holder)}`;
      throw new Error(
        `Cannot reach ${who}: no discovery file at "${hostFile}" after ${String(ARRIVAL_TIMEOUT_MS)}ms (see the log: ${logFile})`,
      );
    }
    await new Promise<void>((resolve) => setTimeout(resolve, ARRIVAL_STEP_MS));
  }
}

/** `app.lock` 里那一格 pid；文件不在、或者读不出那两格，就是没有谁占着 */
function lockPidOf(lockFile: string): number | undefined {
  let raw: string;
  try {
    raw = readFileSync(lockFile, "utf-8");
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
