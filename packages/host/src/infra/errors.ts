/**
 * 宿主的失败分两种，只有一种是这个类：
 *
 * - 跨 wire 的失败（会回给客户端）→ `HostError`：`code` 给客户端做条件判断、给日志分类，
 *   `message` 是按当前语言渲染好的一句成品，`details` 只在客户端确实要据此分支时才有。
 * - 宿主自己的运行事故（启动、文件、磁盘）→ 英文 `Error` + `cause`，只进日志。
 *
 * 「只进日志」的那一半要真的进得去：`Error` 的 `message` / `stack` 都不在可枚举属性里，
 * 把错误对象直接塞进 `{ error }` 这类 detail 再 `JSON.stringify`，写出来的是 `{"error":{}}`
 * （见 {@link describeError}）。
 *
 * `code` 说的是世界的状态，不是入参的形状——形状由边界上的 schema 声明，到这里一律已经成立。
 */
export type ErrorCode =
  | "not_found"
  | "invalid_params"
  | "conflict"
  | "busy"
  | "unsupported"
  | "config_invalid"
  /**
   * 这一版拿不到：registry 上没有这个号，磁盘上也不是这一版。与 `invalid_params` 分开是因为
   * 客户端对两步的下一步不同 —— 前者是「换个版本再挑」，后者是「给出的值不是版本号」。
   */
  | "not_available"
  | "unauthorized";

export class HostError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** 一条日志里能放下的一份错误描述：名字、原文、栈、它自己带的几格、以及 `cause` 链 */
export interface ErrorDetail {
  name: string;
  message: string;
  stack?: string;
  /** `code` / `status` / `errno` 这类错误自己身上的标量（见 {@link describeError}） */
  [key: string]: unknown;
  /** 内层那个错误。外层那句常常只是包装，真正说出原因的是它 */
  cause?: ErrorDetail;
}

/** `cause` 链最多走到第几层 */
const CAUSE_DEPTH = 5;
/** 不是 `Error` 的抛出值折成文本时留多少字 */
const THROWN_CHARS = 500;

/**
 * 任意抛出值 → 一份能直接进日志的普通对象。
 *
 * 三件事，每一件都是「直接塞进去就没了」造成的：
 *
 * 1. `Error` 的 `message` / `stack` / `cause` 都不在可枚举属性里，`JSON.stringify` 只看可枚举属性
 *    —— 于是 `log.error("…", { error })` 写出来的是 `{"error":{}}`。这里是它的唯一替代：把
 *    `message` 与 `stack` 显式摊成字段。
 * 2. `cause` 是「为什么会这样」的下一层（`fetch` 失败包在 `AgentError` 里、`JSON.parse` 失败包在
 *    一层包装里），默认不跟进去。这里跟到底，但不无限跟：`error.cause = error` 这种自指链会把这个
 *    函数变成死循环，而日志是旁路，不能因为它把主流程挂住。
 * 3. 错误自己身上的 `code` / `status` / `errno` 是「哪一类失败」最直接的一格（`SQLITE_BUSY`、
 *    `HTTP 401`），留在对象自己身上，同样进不了 JSON。这里把它们抄成标量。
 *
 * 只抄标量（字符串、数字、布尔）：`response` / `request` / `headers` 这类嵌套对象抄进去会把一行
 * 日志变成一坨没人读的东西，而它们本来也有自己的去处（栈与 `cause` 已经说清了是哪一步）。
 */
export function describeError(error: unknown): ErrorDetail {
  return describe(error, 0, new Set());
}

function describe(value: unknown, depth: number, seen: Set<unknown>): ErrorDetail {
  // 抛出的不是 `Error`（`throw "…"`、`throw { code }`）：名字记成它的类型，正文用它的文本
  if (!(value instanceof Error)) {
    return { name: typeof value, message: thrownText(value) };
  }

  const detail: ErrorDetail = { name: value.name, message: value.message };
  if (value.stack !== undefined) detail.stack = value.stack;

  for (const [key, own] of Object.entries(value)) {
    const kind = typeof own;
    if (kind === "string" || kind === "number" || kind === "boolean") detail[key] = own;
  }

  if (value.cause !== undefined) {
    if (depth + 1 >= CAUSE_DEPTH || seen.has(value.cause)) {
      detail.cause = { name: "truncated", message: "cause chain stops here" };
    } else {
      seen.add(value.cause);
      detail.cause = describe(value.cause, depth + 1, seen);
    }
  }

  return detail;
}

/** 非 `Error` 的抛出值：原样文本，或者它的 JSON（截到 {@link THROWN_CHARS} 字） */
function thrownText(value: unknown): string {
  let text: string;
  try {
    text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  } catch {
    // 循环引用之类结构：给一个能看出「有这么个东西」的占位
    text = String(value);
  }
  return text.length > THROWN_CHARS ? `${text.slice(0, THROWN_CHARS)}…` : text;
}
