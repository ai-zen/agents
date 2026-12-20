import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk/host";
import { isProcessAlive, readHostFile } from "@ai-zen/agents-sdk/server";

const ARRIVAL_TIMEOUT_MS = 20_000;

const ARRIVAL_STEP_MS = 25;

export interface RunningApp {

  readonly url: string;
  readonly pid: number;

  readonly logFile: string;
}

export interface EnsuredApp extends RunningApp {

  readonly started: boolean;
}

export function appLogFile(dataRoot: string): string {
  return join(pathsFor(dataRoot).logs, "app.log");
}

export async function runningApp(dataRoot: string): Promise<RunningApp | undefined> {
  const paths = pathsFor(dataRoot);
  const holder = lockPidOf(paths.appLockFile);
  if (holder === undefined || !isProcessAlive(holder)) return undefined;
  const found = await arrival(paths.hostFile, appLogFile(dataRoot), holder, undefined);
  return { url: found.url, pid: found.pid, logFile: appLogFile(dataRoot) };
}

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

  const sink = openSync(logFile, "a");
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, [entry, "app", "--ai-zen-dir", dataRoot, ...flags], {
      detached: true,
      stdio: ["ignore", sink, sink],
    });
  } finally {

    closeSync(sink);
  }
  let exited: number | null | undefined;
  child.once("exit", (code) => {
    exited = code;
  });

  child.unref();

  const found = await arrival(paths.hostFile, logFile, undefined, () => exited);
  return { url: found.url, pid: found.pid, logFile, started: true };
}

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
