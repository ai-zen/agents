import { type ChildProcess, spawn, spawnSync } from "node:child_process";

export interface ShellPlan {
  readonly file: string;
  readonly args: readonly string[];
}

export function shellPlan(command: string, platform: NodeJS.Platform): ShellPlan {
  if (platform !== "win32") return { file: "/bin/sh", args: ["-c", command] };
  return {
    file: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `${command}\nif ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`,
    ],
  };
}

export const MAX_BUFFER = 16 * 1024 * 1024;

const KILL_GRACE_MS = 2000;

const STDIO_DRAIN_MS = 200;

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly killed: boolean;
  readonly terminated?: "timeout" | "aborted";

  readonly truncated?: boolean;
}

export interface CommandRun {
  readonly result: Promise<CommandResult>;
}

export interface RunCommandOptions {
  readonly command: string;
  readonly cwd: string;

  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export function runCommand(options: RunCommandOptions): CommandRun {
  const { command, cwd, timeoutMs, signal } = options;

  let child: ChildProcess | undefined;
  let settled = false;
  let terminated: CommandResult["terminated"];
  let truncated = false;
  let bytes = 0;
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let timeoutTimer: NodeJS.Timeout | undefined;
  let forceTimer: NodeJS.Timeout | undefined;
  let graceTimer: NodeJS.Timeout | undefined;
  let drainTimer: NodeJS.Timeout | undefined;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  let exited = false;

  let resolveResult: (value: CommandResult) => void = () => undefined;
  const result = new Promise<CommandResult>((resolve) => {
    resolveResult = resolve;
  });

  const settle = (value: CommandResult): void => {
    if (settled) return;
    settled = true;
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (forceTimer) clearTimeout(forceTimer);
    if (graceTimer) clearTimeout(graceTimer);
    if (drainTimer) clearTimeout(drainTimer);
    signal?.removeEventListener("abort", onAbort);
    resolveResult(value);
  };

  const settleFromCollected = (): void => {
    settle({
      stdout: Buffer.concat(out).toString(),
      stderr: Buffer.concat(err).toString(),
      exitCode,
      killed: terminated !== undefined || exitSignal !== null,
      terminated,
      truncated: truncated || undefined,
    });
  };

  function signalGroup(signalName: NodeJS.Signals): void {
    if (!child?.pid) return;
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      child.kill("SIGKILL");
      return;
    }
    try {
      process.kill(-child.pid, signalName);
    } catch {
      child.kill(signalName);
    }
  }

  // The first timeout or cancellation decides the outcome; a command that has already exited, or
  // is already being ended, is not touched by a later one.
  function terminate(kind: "timeout" | "aborted"): void {
    if (settled || exited || terminated !== undefined) return;
    terminated = kind;

    if (process.platform === "win32") {
      // Windows has no termination signal to forward: end the whole process tree.
      signalGroup("SIGKILL");
      graceTimer = setTimeout(settleFromCollected, KILL_GRACE_MS);
      return;
    }
    signalGroup("SIGTERM");
    forceTimer = setTimeout(() => {
      signalGroup("SIGKILL");
      graceTimer = setTimeout(settleFromCollected, KILL_GRACE_MS);
    }, KILL_GRACE_MS);
  }

  function onAbort(): void {
    terminate("aborted");
  }

  if (signal?.aborted === true) {
    settle({ stdout: "", stderr: "", exitCode: null, killed: false, terminated: "aborted" });
    return { result };
  }

  const shell = shellPlan(command, process.platform);
  child = spawn(shell.file, [...shell.args], {
    cwd,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],

    windowsHide: true,
  });

  const collect =
    (target: Buffer[]) =>
    (chunk: Buffer): void => {
      if (truncated) return;
      bytes += chunk.length;
      target.push(chunk);
      if (bytes > MAX_BUFFER) {
        truncated = true;
        signalGroup("SIGKILL");
      }
    };
  child.stdout?.on("data", collect(out));
  child.stderr?.on("data", collect(err));

  child.on("error", (cause) => {
    settle({
      stdout: "",
      stderr: cause.message,
      exitCode: null,
      killed: false,
      terminated,
    });
  });

  child.on("exit", (code, sig) => {
    exited = true;
    exitCode = code;
    exitSignal = sig;

    drainTimer = setTimeout(settleFromCollected, STDIO_DRAIN_MS);
  });

  child.on("close", (code, sig) => {
    if (!exited) {
      exitCode = code;
      exitSignal = sig;
    }
    settleFromCollected();
  });

  signal?.addEventListener("abort", onAbort, { once: true });

  if (timeoutMs !== undefined) {
    timeoutTimer = setTimeout(() => terminate("timeout"), timeoutMs);
  }

  return { result };
}
