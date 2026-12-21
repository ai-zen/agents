import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { isProcessAlive } from "../server-client/hostFile.js";

import type { Paths } from "./App.js";
import type { Log } from "./ports.js";

export interface AppLock {
  release(): void;
}

export function takeAppLock(paths: Paths, log: Log): AppLock {
  const lockFile = paths.appLockFile;
  mkdirSync(dirname(lockFile), { recursive: true });
  const mine = `${lockFile}.${process.pid}`;
  writeFileSync(
    mine,
    `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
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
            `数据根上已有一个 App 在运行（pid ${holder.pid}，数据根 ${paths.dataRoot}）：同一数据根只允许运行一个 App`,
          );
        }

        if (attempt > 0) {
          throw new Error(
            `Cannot take the app lock at "${lockFile}": another process took it over at the same moment`,
          );
        }

        log.warn(
          holder === undefined
            ? `Taking over an unreadable app lock at "${lockFile}": it names no running process`
            : `Taking over the app lock left by pid ${holder.pid} (started ${holder.startedAt}): that process is gone`,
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
): { readonly pid: number; readonly startedAt: string } | undefined {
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
  const { pid, startedAt } = parsed as { pid?: unknown; startedAt?: unknown };
  if (typeof pid !== "number" || typeof startedAt !== "string") return undefined;
  return { pid, startedAt };
}
