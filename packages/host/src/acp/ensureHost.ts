/**
 * 这台机器上那台常驻宿主：读发现文件、探活，不在就在后台拉起一台，再等它把发现文件写出来。
 * 拉起的是同一个可执行文件、同一个数据根：与 `agents-host serve` 起出来的那一台没有区别。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, watch } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";

import { isProcessAlive, readHostFile, type HostFileInfo } from "../hostFile.js";
import type { HostPaths } from "../paths.js";

/** 拉起宿主时它的 stdout 与 stderr 都进这一份 */
const SPAWN_LOG = "acp-spawn.log";

export interface HostAt {
  readonly info: HostFileInfo;
  /** 这一次是自己拉起的：EOF 之后它照旧留着服务别的客户端，这里只用来放开引用 */
  readonly spawned?: ChildProcess;
}

export async function ensureHost(paths: HostPaths): Promise<HostAt> {
  const found = readHostFile(paths.hostFile);
  if (found !== undefined && isProcessAlive(found.pid)) return { info: found };

  const child = await startHost(paths);
  try {
    return { info: await waitForHostFile(paths, child), spawned: child };
  } catch (cause) {
    // 拉不起来：那一台留着只会占着端口与库，收掉它，再把发生的事交给调用方
    child.kill("SIGTERM");
    throw cause;
  }
}

/**
 * 后台拉起一台宿主。`detached` 是有意的：这条 ACP 连接断了之后，那一台照旧服务别的客户端。
 * 这里会出什么错：日志不重定向，宿主的 stderr 就混进本进程的 stderr，把 ACP 这一侧的话冲散。
 */
async function startHost(paths: HostPaths): Promise<ChildProcess> {
  mkdirSync(paths.logs, { recursive: true });
  const script = process.argv[1];
  if (script === undefined) {
    throw new Error(
      "Cannot start a host: this process was not started from a script, there is nothing to run again",
    );
  }

  const log = await open(join(paths.logs, SPAWN_LOG), "a");
  // `--port 0` 是有意的：端口不是用户在这里做的决定，缺省端口可能已经被同一个用户另一份数据根的
  // 宿主占着；地址本来就从发现文件读，这里不需要事先约定一个数
  const child = spawn(
    process.execPath,
    [script, "serve", "--ai-zen-dir", paths.dataRoot, "--port", "0"],
    {
      detached: true,
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  // 子进程拿着自己那一份：这边用完就还，不然它一直挂在本进程的句柄表上
  await log.close();
  return child;
}

/**
 * 等发现文件出现，不猜时长：拉起那一刻起盯着 `run/` 这个目录，谁把它写进来就醒。
 * 子进程比文件先走就没有等的必要了 —— 那一台没起来，句子带上它自己的日志在哪。
 */
async function waitForHostFile(paths: HostPaths, child: ChildProcess): Promise<HostFileInfo> {
  const directory = dirname(paths.hostFile);
  // 目录自己建：要盯着一个位置，那个位置得先在
  mkdirSync(directory, { recursive: true });

  const wakeup = createWakeup();
  let stopped: string | undefined;
  const stop = (reason: string): void => {
    stopped ??= reason;
    wakeup.fire();
  };

  const watcher = watch(directory, () => wakeup.fire());
  watcher.on("error", (cause) => stop(`watching ${directory} failed: ${cause.message}`));
  child.once("exit", (code, signal) => stop(`it exited (${signal ?? `code ${String(code)}`})`));
  child.once("error", (cause) => stop(`it could not start: ${cause.message}`));

  try {
    for (;;) {
      const found = readHostFile(paths.hostFile);
      if (found !== undefined) return found;
      if (stopped !== undefined) {
        throw new Error(
          `Cannot start a host on ${paths.dataRoot}: ${stopped} before writing ${paths.hostFile}; its output is in ${join(paths.logs, SPAWN_LOG)}`,
        );
      }
      await wakeup.next();
    }
  } finally {
    watcher.close();
  }
}

/**
 * 叫醒等的那个人。`fire` 先到也算数：下一圈 `next` 当场就醒 ——
 * 检查与挂上等待之间发生的那一件事因此不会漏掉。
 */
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
