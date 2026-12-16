/** `spawn`：起一条命令就走，不等它。 */
import { spawn } from "node:child_process";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { objectArg, stringArg } from "./args.js";
import { shellPlan } from "./commandRun.js";
import { resolveIn } from "./resolve.js";

/**
 * 只回答「进程起来了没有」，不跟踪退出状态：输出走 `stdio: "ignore"` 直接丢掉，所以命令不存在、
 * 语法错了、脚本一起来就崩这几种「早起的失败」在这里一律看不见 —— 字段因此叫 `started`
 * 而不是 `success`，并在 note 里说清要退出码或输出请用 `exec`。
 * `detached` 为真时它自己成一个进程组，本进程退出之后它还活着（守护进程那一类）。
 * 命令交给哪一层壳与 `exec` 同一处判（`shellPlan`）：两边写的都是同一条命令，而 Windows 上
 * 缺省壳是 cmd.exe，那边模型写 PowerShell 的命令就起不来。
 */
export class SpawnTool implements Tool {
  readonly name = "spawn";
  readonly description =
    "Spawn a command asynchronously and return immediately without waiting for the result. Use it for long-running processes (servers, watchers, GUI apps, etc.) or commands whose result you do not need to wait for. Note: this tool does not capture the command's output itself; to retain or inspect output, use shell redirection to a file inside the command (e.g. `> /path/file`; `>>` append and `|` pipes are supported). The command is parsed and executed by the shell.";
  readonly parameters = {
    type: "object",
    properties: {
      command: { type: "string", description: "Command to execute (including arguments)" },
      cwd: {
        type: ["string", "null"],
        description: "Working directory (null means the current working directory)",
      },
      detached: {
        type: ["boolean", "null"],
        description:
          "Whether to fully detach from the current process group (null means false). When true, the spawned program keeps running even after the current Agent process exits. Use it for daemons or GUI programs that must run independently.",
      },
    },
    required: ["command", "cwd", "detached"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const command = stringArg(args, "command");
    if (command === undefined) return 'spawn expects "command" to be a string';
    const given = stringArg(args, "cwd");
    const cwd = given === undefined ? ctx.cwd : resolveIn(ctx.cwd, given);

    return await new Promise<string>((resolve) => {
      const shell = shellPlan(command, process.platform);
      const child = spawn(shell.file, [...shell.args], {
        cwd,
        detached: args.detached === true,
        stdio: "ignore",
        windowsHide: true,
      });

      // 只有两种结局：确实起来了发 `spawn`，起不来发 `error`
      child.on("error", (cause) => {
        resolve(
          JSON.stringify({
            started: false,
            pid: null,
            message: `Failed to start: ${cause.message}`,
          }),
        );
      });
      child.on("spawn", () => {
        child.unref();
        resolve(
          JSON.stringify({
            started: true,
            pid: child.pid ?? null,
            message: `Process started (PID: ${child.pid ?? "unknown"})`,
            note: "This tool only reports that the process was started; it does not track the exit status. Use exec if you need the exit code or the output.",
          }),
        );
      });
    });
  }
}
