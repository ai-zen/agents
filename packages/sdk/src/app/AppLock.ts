/**
 * 一个数据根上只许有一台 App 活着：`<数据根>/v2/run/app.lock` 那一把独占锁。
 *
 * 为什么要它：一台 App 就是一份数据根上全部活物（活着的会话、它们跑着的那一轮、输入与输出两道闸），
 * 而活物不落库 —— 两台 App 开着同一份库时，「那一段还有没有在跑」两边各答各的（`session.list` 的
 * `alive` 由各自进程里的活物现算），同一段会话两边各投一句就各跑一半，库那一层还会撞写锁。所以第二台
 * 不是「能跑但要小心」，是当场拒开、并把占着的那一个 pid 说出来。
 *
 * 判据只有一处：`link` 那一步的成败。它撞上已有的那一份就失败，因此跨进程的第二台与同一个进程里第二次
 * `new App` 撞的是同一把锁 —— 不必另记一张「这个进程开过哪几份数据根」的表。
 *
 * 为什么是「先把内容写进一份临时文件、再 `link` 到那个名字」而不是 `open(path, "wx")` 写完再关：`wx`
 * 把名字立起来那一刻文件是空的，另一个进程此刻读它只能读到空串、看不出谁在占；`link` 那一步是原子的，
 * 名字出现时内容已经写完了。
 */
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { isProcessAlive } from "../server/HostFile.js";

import type { Paths } from "./App.js";
import type { Log } from "./ports.js";

/**
 * 这把锁：`release()` 把它去掉。持有者只有 `App`（构造时抢，收尾那一趟放），别处不必认它。
 */
export interface AppLock {
  /** 放开：删掉那份锁文件。收尾那一趟与构造完就退的那条路会叫它 */
  release(): void;
}

/**
 * 抢这把锁，交回「怎么放开」。
 *
 * 这里会出什么错（两条都在这一格说）：
 *
 * - 占着的那一个进程还活着（`isProcessAlive`：只有 `ESRCH` 算死）→ 抛，句子点名 pid 与数据根；
 * - 连着抢两趟都没抢到（第一趟撞上陈旧锁、删掉之后又一趟被别人先抢了）→ 抛，句子说的是这一件事。
 */
export function takeAppLock(paths: Paths, log: Log): AppLock {
  const lockFile = paths.appLockFile;
  mkdirSync(dirname(lockFile), { recursive: true });
  const mine = `${lockFile}.${process.pid}`;
  writeFileSync(mine, `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`, "utf-8");
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        linkSync(mine, lockFile);
        return {
          release: () => {
            rmSync(lockFile, { force: true });
          },
        };
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
        const holder = holderOf(lockFile);
        if (holder !== undefined && isProcessAlive(holder.pid)) {
          throw new Error(
            `这份数据根上已经有一台 App 在跑（pid ${holder.pid}, data root ${paths.dataRoot}）：同一数据根只许一台`,
          );
        }
        // 第一趟撞上陈旧锁就收下它并说一句；第二趟还撞上，那就是别人先抢到了（不是陈旧锁的问题了）
        if (attempt > 0) {
          throw new Error(
            `Cannot take the app lock at "${lockFile}": another process took it over at the same moment`,
          );
        }
        // 陈旧锁：上一次那台没走到收尾（被 kill -9、断电、机器重启）。用户看不见 `.lock` 那几行的
        // 来去，只在日志里说一句「上一台还在不在」
        log.warn(
          holder === undefined
            ? `Taking over an unreadable app lock at "${lockFile}": it names no running process`
            : `Taking over the app lock left by pid ${holder.pid} (started ${holder.startedAt}): that process is gone`,
        );
        rmSync(lockFile, { force: true });
      }
    }
  } finally {
    // 临时那一份只在抢锁这一趟用：抢到了，锁文件已经是它的一份硬链接；没抢到，它也不该留在盘上
    rmSync(mine, { force: true });
  }
}

/** 锁里记的那两格：占着的那个进程、它什么时候占的（读不出来就是 `undefined`） */
function holderOf(lockFile: string): { readonly pid: number; readonly startedAt: string } | undefined {
  let raw: string;
  try {
    raw = readFileSync(lockFile, "utf-8");
  } catch {
    // 读不到就是它刚被别人删掉（陈旧锁收尾那一步）：按「没人占」往上走，下一趟 `link` 会说真话
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const { pid, startedAt } = parsed as { pid?: unknown; startedAt?: unknown };
  if (typeof pid !== "number" || typeof startedAt !== "string") return undefined;
  return { pid, startedAt };
}
