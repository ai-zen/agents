import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

// 认出一台宿主只要 pid 与地址：版本、数据根、起的那一刻缺了就缺了，不为此把一台在跑的宿主当成没有
const hostFileSchema = z.object({
  pid: z.number(),
  url: z.string(),
  version: z.string().default("unknown"),
  dataRoot: z.string().default(""),
  started_at: z.string().default(""),
});

export type HostFileInfo = z.infer<typeof hostFileSchema>;

export function readHostFile(path: string): HostFileInfo | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
  try {
    const parsed = hostFileSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {

    return undefined;
  }
}

export function writeHostFile(path: string, info: HostFileInfo): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(info, null, 2)}\n`, "utf8");
  try {
    renameSync(temporary, path);
  } catch (cause) {
    rmSync(temporary, { force: true });
    throw cause;
  }
}

export function clearHostFile(path: string): void {
  rmSync(path, { force: true });
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
