import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface GuardDumpFile {
  readonly name: string;
  readonly content: string;
}

export interface GuardWarningContext {
  readonly dir: string | null;
  readonly files: Readonly<Record<string, string>>;
}

export interface OutputGuardOptions<T> {

  readonly tool: string;

  readonly content: T;

  readonly isOverLimit: (content: T) => boolean;

  readonly dump?: (dir: string, content: T) => readonly GuardDumpFile[];

  readonly buildWarning: (ctx: GuardWarningContext) => string;
}

export async function guardOutput<T>(options: OutputGuardOptions<T>): Promise<T | string> {
  const { tool, content, isOverLimit, dump, buildWarning } = options;

  if (!isOverLimit(content)) return content;
  if (dump === undefined) return buildWarning({ dir: null, files: {} });

  const dir = await createDumpDir(tool);
  const files: Record<string, string> = {};
  for (const file of dump(dir, content)) {
    const target = join(dir, file.name);
    await writeFile(target, file.content, "utf-8");
    files[file.name] = target;
  }
  return buildWarning({ dir, files });
}

export interface HeadTailPreview {
  readonly head: string;
  readonly tail: string;
  readonly omitted: number;
}

export function headTailPreview(text: string, size = 1000): HeadTailPreview {
  if (text.length <= size * 2) return { head: text, tail: "", omitted: 0 };
  return {
    head: text.slice(0, size),
    tail: text.slice(-size),
    omitted: text.length - size * 2,
  };
}

async function createDumpDir(tool: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = Math.random().toString(36).slice(2, 8);
  const dir = join(tmpdir(), "ai-zen", "tool-output", `${tool}-${stamp}-${rand}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
