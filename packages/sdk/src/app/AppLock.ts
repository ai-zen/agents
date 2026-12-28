import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { isProcessAlive } from "../server-client/hostFile.js";

import type { Paths } from "./App.js";
import type { Log } from "./ports.js";
import { passThrough, type Translator } from "./translator/index.js";

export interface AppLock {
  release(): void;
}

export function takeAppLock(paths: Paths, log: Log, t: Translator = passThrough): AppLock {
  const lockFile = paths.appLockFile;
  mkdirSync(dirname(lockFile), { recursive: true });
  const mine = `${lockFile}.${process.pid}`;
  writeFileSync(
    mine,
    `${JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() })}\n`,
    "utf-8",
  );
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
            t(
              "数据根上已有一个 App 在运行（pid {pid}，数据根 {dataRoot}）：同一数据根只允许运行一个 App",
              { pid: holder.pid, dataRoot: paths.dataRoot },
            ),
          );
        }

        if (attempt > 0) {
          throw new Error(
            t("无法取得「{lockFile}」上的 App 锁：另一个进程在同一时刻抢先取得了它", {
              lockFile,
            }),
          );
        }

        log.warn(
          holder === undefined
            ? t("接管「{lockFile}」上无法读取的 App 锁：该锁没有指明任何存活的进程", { lockFile })
            : t("接管 pid {pid}（启动于 {started_at}）留下的 App 锁：那个进程已经不存在了", {
                pid: holder.pid,
                started_at: holder.started_at,
              }),
        );
        rmSync(lockFile, { force: true });
      }
    }
  } finally {
    rmSync(mine, { force: true });
  }
}

function holderOf(
  lockFile: string,
): { readonly pid: number; readonly started_at: string } | undefined {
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
  const { pid, started_at } = parsed as { pid?: unknown; started_at?: unknown };
  if (typeof pid !== "number" || typeof started_at !== "string") return undefined;
  return { pid, started_at };
}
