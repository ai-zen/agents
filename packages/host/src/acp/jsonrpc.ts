/**
 * stdio 那一侧的帧：一行一条 JSON-RPC 2.0，行内没有换行。
 * 这一层只管帧的形状与码，某个方法怎么答由 agent 那一层定。
 */
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

/** 帧的 id：请求带它，通知不带。这一侧发出去的 id 都是数字 */
export type FrameId = number | string;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
export const REQUEST_CANCELLED = -32800;
export const AUTH_REQUIRED = -32000;
export const RESOURCE_NOT_FOUND = -32002;
export const UNSUPPORTED_VERSION = -32022;

/** 一条要交给对端的失败：码、成品句子、可选细节 */
export class Failure extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "Failure";
  }
}

export type Frame =
  | {
      readonly kind: "request";
      readonly id: FrameId;
      readonly method: string;
      readonly params: unknown;
    }
  | { readonly kind: "notification"; readonly method: string; readonly params: unknown }
  /** 对端答回来的那一帧：本进程从不向对端发请求，收到就丢 */
  | { readonly kind: "answer" }
  | { readonly kind: "unreadable"; readonly failure: Failure };

/**
 * 一行字节换成一帧。
 * 这里会出什么错：把没有 `method` 的一帧当成未知方法去答一个 `-32601`，对端等着的那次调用就
 * 永远等不到它自己那个 id 的答复 —— 这一边其实只是收到了一份不该有的东西。
 */
export function parseFrame(line: string): Frame {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return unreadable(PARSE_ERROR, "Cannot read this frame: it is not JSON");
  }
  if (Array.isArray(value)) {
    // 一个 JSON 数组是批量调用：这一侧不用批量，整条按一帧坏帧答一次
    return unreadable(
      INVALID_REQUEST,
      "Cannot read this frame: batches are not part of this protocol",
    );
  }
  if (typeof value !== "object" || value === null) {
    return unreadable(INVALID_REQUEST, "Cannot read this frame: it is not a JSON object");
  }
  const record = value as Record<string, unknown>;
  const method = record["method"];
  const id = record["id"];
  if (typeof method !== "string") {
    if (id !== undefined) return { kind: "answer" };
    return unreadable(INVALID_REQUEST, "Cannot read this frame: it has no method");
  }
  const params = record["params"];
  if (id === undefined) return { kind: "notification", method, params };
  if (id === null) {
    return unreadable(INVALID_REQUEST, "Cannot read this frame: id is null");
  }
  if (typeof id !== "number" && typeof id !== "string") {
    return unreadable(
      INVALID_REQUEST,
      "Cannot read this frame: id is neither a number nor a string",
    );
  }
  return { kind: "request", id, method, params };
}

/** 一次成功的答复 */
export function answer(id: FrameId, result: Record<string, unknown>): void {
  writeFrame({ jsonrpc: "2.0", id, result });
}

/** 一次失败的答复。连帧都读不出来时 `id` 只能是 `null`，对端靠它知道这一条没有对上任何一次调用 */
export function answerError(id: FrameId | null, failure: Failure): void {
  writeFrame({
    jsonrpc: "2.0",
    id,
    error: {
      code: failure.code,
      message: failure.message,
      ...(failure.data === undefined ? {} : { data: failure.data }),
    },
  });
}

/** 一条通知：没有 id，也就没有答复 */
export function notify(method: string, params: unknown): void {
  writeFrame({ jsonrpc: "2.0", method, params });
}

/** stdin 一行一条；读到 EOF 就把循环交回去，调用方据此收尾 */
export async function* readLines(input: Readable): AsyncIterable<string> {
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line === "") continue;
    yield line;
  }
}

/**
 * stdout 上只走帧：这里写进去别的东西，对端整条流都解析不动了。
 * 帧里出现换行就断了「一行一条」，所以一律先 stringify 再补一个换行 —— JSON 把正文里的换行
 * 转义成 `\n` 两个字符，正文因此不会真的换行。
 */
function writeFrame(frame: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

function unreadable(code: number, message: string): Frame {
  return { kind: "unreadable", failure: new Failure(code, message) };
}
