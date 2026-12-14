/**
 * 一份现场写成文件：出错那一刻这一段的消息数组与那条错误。
 *
 * 写的就是消息数组 —— 那是出错之后还留在手上的唯一东西，含失败的那一条（它身上挂着同一个错误实例，
 * 原因链也挂在它上面）。写完交回文件路径，通知那一侧拿它写给人看的那一句。
 *
 * 写不成往上抛：调用方在 `agent.failed` 的派发栈后面，它自己接住（写一行 stderr）。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentError } from "@ai-zen/agents-core";
import type { AgentNS } from "@ai-zen/agents-core";

import type { Clock } from "../../app/ports.js";

/** 出错那一刻那几格：全是标量，总线上的载荷原样递进来（正文不在里面，正文在 `messages` 里） */
export interface CrashErrorCells {
  /** `AgentError.code`；不是那一类错误时是 `null` */
  readonly code: string | null;
  /** 那条错误的原文 */
  readonly message: string | null;
  /** 出错的那条消息（如果有）：它在 `messages` 里，身上挂着同一个错误实例 */
  readonly messageId: string | null;
}

export interface CrashDumpInput {
  /** 落盘目录（`<数据根>/logs/crash`），不在就建 */
  readonly dir: string;
  readonly sessionId: string;
  readonly messages: readonly AgentNS.Message[];
  /**
   * 那条错误本身，或者它剩下的一把标量（{@link CrashErrorCells}）。
   *
   * 两种都收是因为它有两个来路：出错的那条消息还在手上时交的是**那个实例**（栈与原因链都在它身上，
   * 而这两样是这份现场最该读的东西），只有总线那几格时交的是标量。交错误实例这条路要在这里摊开，
   * 不能指望 `JSON.stringify`：`AgentError` 自带 `toJSON()`，而 `JSON.stringify` 先调它再调 replacer
   * —— 它落到 replacer 手上时已经不是 `Error` 了，栈与 `cause` 在那一步之前就没了。
   */
  readonly error: Error | CrashErrorCells;
}

/**
 * 写一份现场，交回文件路径。
 *
 * 文件名是 `<会话 id>-<毫秒>.json`：同一段会话的几份现场按时间排得开，而会话 id 留在名字里是为了
 * 一眼看得出这是哪一段（不哈希）。会话 id 里可能有的路径分隔符与非可见字符换成 `_`。
 */
export async function writeCrashDump(input: CrashDumpInput, clock: Clock): Promise<string> {
  await mkdir(input.dir, { recursive: true });
  const file = join(input.dir, `${fileNameOf(input.sessionId)}-${clock.now()}.json`);
  const body = `${JSON.stringify(
    {
      capturedAt: new Date().toISOString(),
      sessionId: input.sessionId,
      error: errorOf(input.error),
      messages: input.messages,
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
 * `JSON.stringify` 把 `Error` 折成 `{}`：摊开它，否则文件里最该读的那两格是空的。
 *
 * 摊的是这三样加上原因链：原文、栈（「走到哪一步」），以及 `AgentError` 自带的那一格码。
 * 原因链最要紧 —— `AgentError` 那句话常常只是「流断了」，真正说明白原因的是它 `cause` 上那个带着
 * HTTP 状态与响应体的错误；只留外层一句，这份现场就白存了。
 *
 * 走得到这里的是消息数组里那些错误（每一条失败消息的 `error` 都是 `Error` 实例）。
 */
function errorToPlain(_key: string, value: unknown): unknown {
  return value instanceof Error ? plainError(value) : value;
}

/** 顶格那一格：错误实例摊开，标量原样 */
function errorOf(error: CrashDumpInput["error"]): unknown {
  return error instanceof Error ? plainError(error) : error;
}

function plainError(error: Error): Record<string, unknown> {
  return {
    name: error.name,
    message: error.message,
    stack: error.stack ?? null,
    ...(error instanceof AgentError ? { code: error.code } : {}),
    ...(error.cause === undefined
      ? {}
      : { cause: error.cause instanceof Error ? plainError(error.cause) : String(error.cause) }),
  };
}
