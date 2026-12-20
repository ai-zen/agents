import { type ChildProcess, spawn } from "node:child_process";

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
    if (graceTimer) clearTimeout(graceTimer);
    if (drainTimer) clearTimeout(drainTimer);
    signal?.removeEventListener("abort", onAbort);
    resolveResult(value);
  };

  const settleFromCollected = (forced?: "timeout"): void => {
    settle({
      stdout: Buffer.concat(out).toString(),
      stderr: Buffer.concat(err).toString(),
      exitCode,
      killed: terminated !== undefined || exitSignal !== null,
      terminated: terminated ?? forced,
      truncated: truncated || undefined,
    });
  };

  function killProcessGroup(): void {
    if (!child?.pid) return;
    if (process.platform === "win32") {
      child.kill("SIGKILL");
      return;
    }
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }

  const abortedResult = (): CommandResult => ({
    stdout: "",
    stderr: "Process aborted",
    exitCode: null,
    killed: true,
    terminated: "aborted",
  });

  function onAbort(): void {
    terminated = "aborted";
    killProcessGroup();
    settle(abortedResult());
  }

  if (signal?.aborted === true) {
    settle(abortedResult());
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
        killProcessGroup();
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

    drainTimer = setTimeout(() => settleFromCollected(), STDIO_DRAIN_MS);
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
    timeoutTimer = setTimeout(() => {
      terminated = "timeout";
      killProcessGroup();
      graceTimer = setTimeout(() => {
        settle({
          stdout: Buffer.concat(out).toString(),
          stderr: Buffer.concat(err).toString(),
          exitCode: null,
          killed: true,
          terminated: "timeout",
        });
      }, KILL_GRACE_MS);
    }, timeoutMs);
  }

  return { result };
}
