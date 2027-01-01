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
              "An App is already running on this data root (pid {pid}, data root {dataRoot}): only one App may run per data root",
              { pid: holder.pid, dataRoot: paths.dataRoot },
            ),
          );
        }

        if (attempt > 0) {
          throw new Error(
            t(
              'Could not take the app lock at "{lockFile}": another process took it over at the same moment',
              {
                lockFile,
              },
            ),
          );
        }

        log.warn(
          holder === undefined
            ? t('Taking over an unreadable app lock at "{lockFile}": it names no running process', {
                lockFile,
              })
            : t(
                "Taking over the app lock left by pid {pid} (started {started_at}): that process is gone",
                {
                  pid: holder.pid,
                  started_at: holder.started_at,
                },
              ),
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
