/** `exec`：跑一条 shell 命令。 */
import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, positiveArg, stringArg } from "./args.js";
import { commandOutputContent } from "./commandOutput.js";
import { runCommand } from "./commandRun.js";

/**
 * 超时必填：一条跑不完的命令会把这一段会话一直卡在「正在工作」上，而模型没有别的办法叫停它。
 * 超时或被中止时收的是整个进程组（见 `runCommand`），不是只收 shell；`ctx.signal` 是用户点停止
 * 那一刻被 abort 的那一个。
 *
 * 描述里只写一句「Windows 上是 PowerShell」，不逐条列别名：Windows PowerShell 5.1 里 `curl` 是
 * `Invoke-WebRequest`、`ls` / `rm` / `cat` 也是一批别名，而那一批随版本与模块变 —— 写进描述的那份
 * 名单过了两版就是错的。模型知道接的是哪一层壳，剩下的自己问它。
 *
 * 这里会出什么错：Windows 上 PowerShell 自己那条命令（cmdlet，不是原生程序）失败时不设
 * `$LASTEXITCODE`，`runCommand` 交回来的 `exitCode` 仍是 0，只有 stderr 那句话说得清它失败过。
 * 那一条要另立一套错误语义（`$ErrorActionPreference = 'Stop'` 或 try/catch 会把非终止错误与警告
 * 一起当失败），而 `shellPlan` 只读 `$LASTEXITCODE`。
 */
export class ExecTool implements Tool {
  readonly name = "exec";
  readonly description =
    "Execute a shell command in the session's project directory and return its output and exit " +
    "code. A timeout in milliseconds is required. Each call starts a new process, so a change of " +
    "directory does not carry over. On Windows the command runs in PowerShell (powershell.exe), " +
    "not in cmd.exe.";
  readonly parameters = {
    type: "object",
    properties: {
      command: { type: "string", description: "Command to execute" },
      timeout: {
        type: "number",
        description: "Timeout in milliseconds (required). The process is killed on timeout.",
      },
    },
    required: ["command", "timeout"],
    additionalProperties: false,
  };

  constructor(private readonly deps: ToolDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const command = stringArg(args, "command");
    if (command === undefined) return 'exec expects "command" to be a string';
    const timeout = positiveArg(args, "timeout");
    if (timeout === undefined) {
      return `exec expects "timeout" to be a positive number of milliseconds, got ${JSON.stringify(args.timeout)}`;
    }

    const run = runCommand({
      command,
      cwd: ctx.cwd,
      timeoutMs: timeout,
      signal: ctx.signal,
    });
    const result = await run.result;
    // 上限按**这一次调用所在那个目录**那一层读（`TRD.md` §18：项目 → 数据根 → 默认）：把根上那一份
    // 存在构造参数里的话，同一个目录里两个项目会各读各的另一个数
    return await commandOutputContent({
      tool: "exec",
      result,
      limit: this.deps.settings.scoped({ cwd: ctx.cwd }).maxToolOutput,
    });
  }
}
