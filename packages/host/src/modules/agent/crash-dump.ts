import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Agent } from "@ai-zen/agents-core";

import { describeError } from "../../infra/errors.js";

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
      // 顶层这一格是这份现场的主角，先摊开再交给 `JSON.stringify`：`AgentError` 自带 `toJSON()`
      // （履行的是「落库只要 `{code, message}` 能重建」，见 core 的 `AgentError`），而
      // `JSON.stringify` 先调 `toJSON()` 再调 replacer —— 它落到 replacer 手上时已经不是 `Error`
      // 了，栈与 `cause` 在这一步之前就没了
      error: describeError(input.error),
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

/**
 * `JSON.stringify` 把 `Error` 折成 `{}`：摊开它，否则文件里最该读的那一格是空的。
 *
 * 摊法就是日志那一套（`describeError`）：`message` / `stack` / 它自己带的 `code`、以及 `cause`
 * 链。后一条是这份文件的关键：`AgentError` 的那句话常常只是「流断了」，真正说明白原因的是它
 * `cause` 上那个带着 HTTP 状态与响应体的错误 —— 只留外层一句，这份现场就白存了。
 *
 * 走得到这里的是消息数组里那些没有 `toJSON()` 的错误（顶层那个已经在上面摊开过了）。
 */
function errorToPlain(_key: string, value: unknown): unknown {
  return value instanceof Error ? describeError(value) : value;
}

