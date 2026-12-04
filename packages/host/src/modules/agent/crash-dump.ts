import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Agent } from "@ai-zen/agents-core";

export interface CrashDumpInput {
  /** 落盘目录（`<数据根>/logs/crash`） */
  readonly dir: string;
  readonly sessionId: string;
  readonly agent: Agent;
  readonly error: unknown;
}

/**
 * 出错那一刻把这一段的消息写到文件里，交回文件路径。
 *
 * 写的就是消息数组：那是出错之后还留在手上的唯一东西，含失败的那一条。写不成往上抛 ——
 * 调用方在 `failed` 的派发栈上，它自己接住（见 `HostObserver`）。
 */
export async function writeCrashDump(input: CrashDumpInput): Promise<string> {
  await mkdir(input.dir, { recursive: true });
  const file = join(input.dir, `${fileNameOf(input.sessionId)}-${Date.now()}.json`);
  const body = `${JSON.stringify(
    {
      capturedAt: new Date().toISOString(),
      error: input.error,
      messages: input.agent.messages,
    },
    errorToPlain,
    2,
  )}\n`;
  await writeFile(file, body, "utf8");
  return file;
}

/** 文件名里的会话 id：换掉路径分隔符与非可见字符，不哈希（要能一眼认出是哪一段） */
function fileNameOf(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** `JSON.stringify` 把 `Error` 折成 `{}`：摊开它，否则文件里最该读的那一格是空的 */
function errorToPlain(_key: string, value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  const code = (value as { code?: unknown }).code;
  return { name: value.name, message: value.message, stack: value.stack, code };
}
