import { MAX_BUFFER, type CommandResult } from "./commandRun.js";
import { guardOutput, headTailPreview, type GuardDumpFile } from "./outputGuard.js";

export async function commandOutputContent(options: {

  readonly tool: string;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly result: CommandResult;

  readonly limit: number;
}): Promise<string> {
  const { tool, fields = {}, result, limit } = options;

  const truncationNote = result.truncated
    ? `Output exceeded the ${MAX_BUFFER}-byte in-memory cap: the process was terminated and the output was truncated there, so the tail is lost.`
    : undefined;

  const guarded = await guardOutput({
    tool,
    content: result,
    isOverLimit: (output) => output.stdout.length + output.stderr.length > limit,
    dump: (_dir, output): readonly GuardDumpFile[] => [
      { name: "stdout.log", content: output.stdout },
      { name: "stderr.log", content: output.stderr },
    ],
    buildWarning: (ctx) => {
      const stdout = headTailPreview(result.stdout);
      const stderr = headTailPreview(result.stderr);
      return JSON.stringify({
        ...fields,
        outputTooLarge: true,
        warning:
          `Output too large: stdout + stderr total ${result.stdout.length + result.stderr.length} characters, ` +
          `exceeds the limit of ${limit} characters. The output as captured is available in separate files (stdout.log / stderr.log); use read to fetch it in chunks`,
        ...(truncationNote === undefined ? {} : { truncated: true, truncationNote }),
        files: ctx.files,
        stdout: { chars: result.stdout.length, lines: countLines(result.stdout), ...stdout },
        stderr: { chars: result.stderr.length, lines: countLines(result.stderr), ...stderr },
        exitCode: result.exitCode,
        killed: result.killed,
        terminated: result.terminated,
      });
    },
  });

  if (typeof guarded === "string") return guarded;
  return JSON.stringify(
    result.truncated === true ? { ...guarded, truncated: true, truncationNote } : guarded,
  );
}

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split("\n").length;
}
