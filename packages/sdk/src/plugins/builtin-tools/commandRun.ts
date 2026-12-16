/**
 * 起一条命令、收回它的输出与退出状态。
 *
 * `spawn` 的传参与裸调用有几处不同，各有原因：
 *
 * - 哪一层壳由 {@link shellPlan} 说：POSIX 那一边是 `/bin/sh -c`，Windows 那一边是 PowerShell。
 *   不交给 `shell: true`，是因为它在 Windows 上缺省拿 `ComSpec`（cmd.exe）：那样一句 PowerShell
 *   的命令跑不到，而且 cmd 会把它自己那一层引号规则再加在命令上 —— 同一句命令在两处解析出两个样子。
 * - `detached: true` 让子进程成为新进程组的组长，于是 `-pid` 就是「这一组所有的进程」。只杀 shell
 *   会把后代留成孤儿（`cmd | cat`、`sh -c 'sleep 100 &'` 都会漏），而模型看到的是一句「已中止」、
 *   后台还跑着一个没停的东西。
 * - 输出攒在两个缓冲区里合计计数，到 {@link MAX_BUFFER} 就停手并杀掉进程组 —— 再攒也存不下。
 * - 收尾不只听 `close`：子进程已退出而 stdio 还被后代占着时，攒完已到的输出就收尾，
 *   否则要等那些后代自己退出。
 *
 * `child_process.exec()` 会忽略 `detached`，所以这里走 `spawn`。
 */
import { type ChildProcess, spawn } from "node:child_process";

/** 一条命令交给谁跑：起哪个程序、带哪几个参数 */
export interface ShellPlan {
  readonly file: string;
  readonly args: readonly string[];
}

/**
 * 这一条命令交给哪一层壳。**纯函数**：平台由调用方给，于是 Linux 上也能看 Windows 那一支拼出什么。
 *
 * Windows 那一支要把 `$LASTEXITCODE` 换成进程退出码：PowerShell 跑原生命令时，命令失败了它自己的
 * 进程退出码仍然是 0，于是 `exec` 交给模型的那一格 `exitCode` 永远是 0，一次失败看起来像成功。
 * 命令后面那一句在脚本末尾读一次 `$LASTEXITCODE`；整段没跑过原生命令时它是 `$null`，退出码保持 0。
 */
export function shellPlan(command: string, platform: NodeJS.Platform): ShellPlan {
  if (platform !== "win32") return { file: "/bin/sh", args: ["-c", command] };
  return {
    file: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", powershellScript(command)],
  };
}

/** PowerShell 那一份脚本：原样那句命令，末尾把 `$LASTEXITCODE` 交成进程退出码 */
function powershellScript(command: string): string {
  return `${command}\nif ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`;
}

/** stdout 与 stderr 的内存上限（字节，两流合计）；撞上就杀掉进程组并把输出截在那里 */
export const MAX_BUFFER = 16 * 1024 * 1024;

/** 进程组 SIGKILL 之后等回调的兜底时长：管道被孤儿进程占住时，不至于永远挂在这一句上 */
const KILL_GRACE_MS = 2000;

/** 子进程已退出、stdio 仍被后代占住时，攒完已到的输出就收尾 */
const STDIO_DRAIN_MS = 200;

/** 一条命令的收场：输出、退出状态、因何终止 */
export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly killed: boolean;
  readonly terminated?: "timeout" | "aborted";
  /** 输出达到 {@link MAX_BUFFER} 被截断：尾部丢了，进程因此被终止 */
  readonly truncated?: boolean;
}

/** 起好的一条命令；结果另走一句 promise */
export interface CommandRun {
  readonly result: Promise<CommandResult>;
}

export interface RunCommandOptions {
  readonly command: string;
  readonly cwd: string;
  /** 超时（毫秒）；不给就一直跑到进程自己结束 */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/**
 * 起一条命令，收回它的输出与退出状态。结果不会 reject：起不来、超时、被中止都折成一份结果，
 * 工具那一层只负责把它交给模型。
 */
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

  /** 用已收集到的输出收尾（子进程已经退出或被杀） */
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

  /** 杀整个进程组，不是只杀 shell */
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

  // 写成函数而不是常量：`settle` 要摘掉它，而最前面那条「已经中止」的收场也走 `settle`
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
    // 输出走管道，不需要也不该给用户弹一个终端窗口；服务端自己是无控制台起的，
    // 不 hide 的话每次调用都会新分配一个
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
    // 已退出但 stdio 可能还被后代占着（如 `cmd &`）：只等一小会儿就收尾
    drainTimer = setTimeout(() => settleFromCollected(), STDIO_DRAIN_MS);
  });

  child.on("close", (code, sig) => {
    if (!exited) {
      exitCode = code;
      exitSignal = sig;
    }
    settleFromCollected();
  });

  // 中止：整组回收并立即交回，不等回调 —— 用户点了停止，这一轮不该再等三十秒
  signal?.addEventListener("abort", onAbort, { once: true });

  // 超时：整组回收之后优先等回调，好把已收集到的输出带回去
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
