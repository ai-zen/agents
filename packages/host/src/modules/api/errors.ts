import { AgentError } from "@ai-zen/agents-core";
import type { LogLevel } from "@ai-zen/agents-logger";
import type { TRPCError } from "@trpc/server";
import { TRPC_ERROR_CODES_BY_KEY } from "@trpc/server/rpc";

import { HostError, describeError, type ErrorCode } from "../../infra/errors.js";
import type { Translator } from "../i18n/index.js";

/**
 * `HostError.code` 到 tRPC 自带码的对应。
 *
 * 这张表管的是 `data.code` 那一格，它不是客户端分支用的那一格（客户端认的是 `data.hostCode`，
 * 见下面那一层）。留着它是为了两件事：tRPC 自己的机制要一个这样的码才发得出那一帧；还没升级的
 * 客户端只读这一格，按它分支。
 *
 * 八个码落到七个 tRPC 码上，合起来的两对正是这一套分不开的地方：`busy` 与 `conflict` 都在
 * `CONFLICT` 上，`not_available` 与 `not_found` 都在 `NOT_FOUND` 上。「这段会话还在跑，等它
 * 停下来」与「有人先动了一步」是两件事，「换个版本再挑」与「给出的值不是版本号」也是两件事，
 * 各要一条分支 —— 这就是 `hostCode` 那一格存在的理由。
 */
const TRPC_CODES: Record<ErrorCode, keyof typeof TRPC_ERROR_CODES_BY_KEY> = {
  not_found: "NOT_FOUND",
  invalid_params: "BAD_REQUEST",
  conflict: "CONFLICT",
  busy: "CONFLICT",
  unsupported: "NOT_IMPLEMENTED",
  config_invalid: "PRECONDITION_FAILED",
  not_available: "NOT_FOUND",
  unauthorized: "UNAUTHORIZED",
};

/**
 * 不是 `HostError` 的那几类失败：`hostCode` 就落在这四个词上。
 *
 * 它们是这一层认出来的，不是宿主某处 `throw` 出来的（所以在 `ErrorCode` 之外）。四个词各自对应
 * 一种下一步动作，混成一个「内部错误」会让客户端和读日志的人对着同一句话做无用的猜：
 *
 * - `input_invalid`：调用方的字段不对，改客户端或改调用就对了；
 * - `output_invalid`：宿主自己的数据不合它自己声明的契约，要修的是宿主（数据或契约）；
 * - `downstream`：模型端点 / MCP 服务器那一侧没成，宿主是受害者；
 * - `internal`：宿主自己的代码在跑的时候炸了，谁都不是，修宿主。
 */
type OtherCode = "input_invalid" | "output_invalid" | "downstream" | "internal";

/** `data.hostCode` 可能取的每一个值：宿主那八个码，加这一层认出来的四个 */
export type FailureCode = ErrorCode | OtherCode;

/**
 * tRPC 在 `.output()` 那一层拒掉自己数据时给的那句原话。
 *
 * 它的 `code` 与宿主自己的 bug 一样是 `INTERNAL_SERVER_ERROR`，只认码分不开；而这两件事要做的
 * 下一步完全不同，所以只能认这句话本身。它是 tRPC 的内部字面量（`createOutputMiddleware`），
 * 不是我们的财产 —— `errors.test.ts` 有一条用例拿真 tRPC 调用钉着它，升级之后它一改字，红的是
 * 那条用例，不是用户的界面上多一句「宿主内部出错」。
 */
const OUTPUT_VALIDATION_FAILED = "Output validation failed";

/** 上屏那句里留多少字的原文 */
const ORIGINAL_CHARS = 300;
/** 结构化 issue 最多留几条、每条多少字 */
const ISSUE_LIMIT = 5;
const ISSUE_CHARS = 200;
/** 日志里留多少字的入参 */
const INPUT_CHARS = 2_000;

/**
 * 失败出网的那一帧。
 *
 * 三格各管一件事，客户端不必再猜：
 *
 * - `message`：给人看的一句成品。它已经带上了原文里最具体的那一段，所以截屏、贴给同事、
 *   抄进 issue 的时候不会只剩一句「出错了」；
 * - `data.hostCode`：客户端分支用的那一格（`FailureCode`）；
 * - `data.original` / `data.errorName` / `data.issues`：原文与它的结构。栈不出网 —— 它说的是
 *   宿主的实现，不是「发生了什么」，而客户端后面要给用户看的是后者。真要看栈，它在
 *   `host.log` 里（`failureLog` 那一份）。
 */
export interface FailureShape {
  message: string;
  code: number;
  data: {
    hostCode: FailureCode;
    code: keyof typeof TRPC_ERROR_CODES_BY_KEY;
    /** 哪个 procedure 抛的。tRPC 自己给的，原样留着 */
    path: string | undefined;
    /** 宿主自己那个码的附带事实（只有 `HostError` 有） */
    details?: Record<string, unknown>;
    /** 原始那句话（只有非 `HostError` 有）。换行压成空格，超过 {@link ORIGINAL_CHARS} 字截断 */
    original?: string;
    /** 原错误的类名（`TypeError` / `ZodError` / `SyntaxError` …）：只说 `original` 看不出是哪一类 */
    errorName?: string;
    /** zod 的 issues，`路径: 那句话` 的样子，最多 {@link ISSUE_LIMIT} 条 */
    issues?: string[];
  };
}

/** 格式化那一层要的那两格（tRPC 交过来的是这几格的一个超集） */
export interface FailureInput {
  readonly error: TRPCError;
  readonly path: string | undefined;
}

/**
 * 失败出网的那一层。
 *
 * tRPC 把 resolver 抛出的 `HostError` 包成一个 `INTERNAL_SERVER_ERROR`，原错误只剩在 `cause`
 * 里；默认形状因此会把 `code` 折成 `INTERNAL_SERVER_ERROR`、把 `details` 整个丢掉。这里按
 * `HostError` 的三格重建，另加一格 `hostCode`：`data.hostCode` 是宿主自己的那个码（语义层，
 * 客户端按它分支）、`data.code` 换成 tRPC 的码（传输层，以及只读这一格的老客户端）、
 * `message` 用已经渲染好的那一句成品、`details` 原样带出去。
 *
 * 其余的一律不是 `HostError` —— 那是宿主自己的运行事故（英文原文 + `cause`）、边界上的入参拒绝、
 * 输出契约对不上、或者下游没成。它们此前都被换成同一句固定的「宿主内部出错，这次调用没有完成」，
 * 原文哪儿都没有：日志没接、出网的形状里也没有。现在按 {@link FailureShape} 那一套走：
 * `hostCode` 说是哪一类，`original` 与 `errorName` 是原文，`issues` 是它自己的结构，句子带上
 * 最具体的那一段。栈仍然不出网，它进 `host.log`（见 {@link failureLog}）。
 *
 * 语言在调用那一刻由 `t` 现读：这个函数拿的是装配根上那一份翻译函数，不是语言快照。
 */
export function hostErrorFormatter(t: Translator) {
  return ({ error, path }: FailureInput): FailureShape => {
    const cause = error.cause;

    if (cause instanceof HostError) {
      const code = TRPC_CODES[cause.code];
      return {
        message: cause.message,
        code: TRPC_ERROR_CODES_BY_KEY[code],
        // 不带 `httpStatus`：它说的是 `code` 换掉之前那个码的状态，留着就与 `code` 自相矛盾。
        // `path` 是 tRPC 自己往 `data` 里放的那一格（哪个 procedure 抛的），照旧留着。
        data: {
          hostCode: cause.code,
          code,
          path,
          details: cause.details,
        },
      };
    }

    const hostCode = kindOf(error);
    const issues = issuesOf(cause);
    const original = oneLine(rawMessageOf(error), ORIGINAL_CHARS);

    return {
      message: sentenceOf(t, hostCode, issues?.[0] ?? original),
      // 入参被拒那一类的码不是我们换的，仍是 tRPC 给的那个（`BAD_REQUEST`）：它就是这件事的意思
      code: TRPC_ERROR_CODES_BY_KEY[error.code],
      data: {
        hostCode,
        code: error.code,
        path,
        original,
        errorName: nameOf(cause ?? error),
        ...(issues === undefined ? {} : { issues }),
      },
    };
  };
}

/** tRPC 交给适配器 `onError` 的那几格（`ctx` 与 `req` 这里用不上） */
export interface FailureEvent {
  readonly error: TRPCError;
  readonly type?: string;
  readonly path?: string;
  readonly input?: unknown;
}

/** 一次失败写给 `host.log` 的那一行 */
export interface FailureLog {
  readonly level: LogLevel;
  /** 行首那句（英文）：日志面向开发者与日志聚合，不跟界面语言一起分叉 */
  readonly message: string;
  readonly detail: Record<string, unknown>;
}

/**
 * 一次 tRPC 失败 → `host.log` 里的一行。
 *
 * 这是原始错误的**唯一**去处：出网那一帧刻意不带栈（见 {@link FailureShape}），而客户端拿到的
 * 只有那一帧。留四样，正好是查一次事故时要问的四件事：哪一类（`hostCode`）、哪条 procedure
 * （`path`）、传了什么（`input`）、原文与栈（`error`，含 `cause` 链）。
 *
 * 装配根把它接在 `applyWSSHandler` 的 `onError` 上。那一格此前没接：`host.log` 里连 `/sessions`
 * 那一次失败的栈都没有 —— 那一次的输出校验失败，到这儿为止哪儿都没留下原文。
 */
export function failureLog({ error, type, path, input }: FailureEvent): FailureLog {
  const cause = error.cause;
  const hostCode: FailureCode = cause instanceof HostError ? cause.code : kindOf(error);
  const issues = issuesOf(cause);

  return {
    level: LEVELS[hostCode],
    message: logLineOf(hostCode),
    detail: {
      type,
      path,
      hostCode,
      code: error.code,
      ...(issues === undefined ? {} : { issues }),
      ...(input === undefined ? {} : { input: oneLine(safeJson(input), INPUT_CHARS) }),
      // 记原始那一个，不记外面那个 `TRPCError`：外层是 tRPC 的包装（它的 `message` 是从 `cause`
      // 抄来的、`stack` 也是抄来的），而它多出来的那一格 `code` 上面已经有了
      error: describeError(cause ?? error),
    },
  };
}

/**
 * 这一帧是哪一类失败。
 *
 * 次序就是判据的强弱：输出校验那句话最硬（见 {@link OUTPUT_VALIDATION_FAILED}），其次 tRPC
 * 在入参边界上给的 `BAD_REQUEST`，再次「错误是从一次外部回应上来的」，剩下的才是宿主自己。
 */
function kindOf(error: TRPCError): OtherCode {
  if (error.message === OUTPUT_VALIDATION_FAILED) return "output_invalid";
  if (error.code === "BAD_REQUEST") return "input_invalid";
  if (isDownstream(error.cause)) return "downstream";
  return "internal";
}

/**
 * 这个错误是不是从下游那一次请求上来的。
 *
 * 两个判据：core 的 `AgentError`（`request-failed` / `stream-failed` —— Agent 那一层把它收到
 * 这个形状），或者身上挂着一个数字 `status`（HTTP 客户端在拒的时候把它挂在错误上）。两者说的
 * 都是同一件事：这个失败来自别人给我们的回应，不是宿主自己算出来的。
 */
function isDownstream(value: unknown): boolean {
  if (value instanceof AgentError) return true;
  if (typeof value !== "object" || value === null) return false;
  return typeof (value as { status?: unknown }).status === "number";
}

/**
 * 上屏那一句。
 *
 * 带 `{original}`：一句固定的「出错」等于没说，而原文里（`SQLITE_BUSY: database is locked`、
 * `0.nameSource: Invalid option: …`）恰好是用户与开发者唯一能据以动手的那一段。四条各说一件事，
 * 因为读者要做的下一步是四样：改入参、去查宿主的数据、去看下游、报一个 bug。
 *
 * 字面量直接写在 `t(...)` 里，不放进一张表：词典守卫按「源码里 `t("…")` 的字面量」核对译文，
 * 绕一层表就成了一条没人用的译文。
 */
function sentenceOf(t: Translator, code: OtherCode, original: string): string {
  switch (code) {
    case "input_invalid":
      return t("这次调用的入参不合法：{original}", { original });
    case "output_invalid":
      return t("宿主返回的数据不符合契约，这是宿主自己的问题：{original}", { original });
    case "downstream":
      return t("下游那一步没成：{original}", { original });
    case "internal":
      return t("宿主内部出错，这次调用没有完成：{original}", { original });
  }
}

/**
 * 日志那一行是哪一档。
 *
 * `warn` 的那几个是「宿主照着约定拒了」：客户端能改，看日志的人不必动手。`error` 的三个都要有人
 * 去看 —— 宿主自己炸了、自己的数据不合契约、下游没成。
 */
const LEVELS: Record<FailureCode, LogLevel> = {
  not_found: "warn",
  invalid_params: "warn",
  conflict: "warn",
  busy: "warn",
  unsupported: "warn",
  config_invalid: "warn",
  not_available: "warn",
  unauthorized: "warn",
  input_invalid: "warn",
  internal: "error",
  output_invalid: "error",
  downstream: "error",
};

/**
 * 行首那句。前缀统一是 `tRPC call`，于是一整类可以一起 grep；输出契约那一条另有自己的说法 ——
 * 「宿主自己的数据不合契约」是这次事故那一类，它要能一眼从别的失败里分出来。
 */
function logLineOf(code: FailureCode): string {
  switch (code) {
    case "input_invalid":
      return "tRPC call rejected at the input boundary";
    case "output_invalid":
      return "tRPC call rejected at the output boundary";
    case "downstream":
      return "tRPC call failed downstream";
    case "internal":
      return "tRPC call threw inside the host";
    default:
      return `tRPC call refused: ${code}`;
  }
}

/**
 * 原始那一句。它取的是 `cause` 的 `message`，不是 `TRPCError` 那一层的：输出校验失败时外层那句
 * 是 tRPC 的固定话（`Output validation failed`），真正说明白哪一格不对的是里面那个 zod 错误。
 */
function rawMessageOf(error: TRPCError): string {
  return error.cause instanceof Error ? error.cause.message : error.message;
}

/** 原错误的类名。`original` 只有一句话，看不出它是 `SyntaxError` 还是 `HostError` */
function nameOf(value: unknown): string {
  return value instanceof Error ? value.name : typeof value;
}

/**
 * zod 的 issues，摊成 `路径: 那句话`。
 *
 * 「11 行里是哪一行、哪一格不对」只有这一格说得出来：`original` 是整份 issues 的 JSON，截断之后
 * 常常只剩开头几个字。条数与每一条的长度都封顶 —— 一份输出契约对不上时可能是几十条。
 */
function issuesOf(cause: unknown): string[] | undefined {
  if (typeof cause !== "object" || cause === null) return undefined;
  const issues = (cause as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return undefined;

  return issues.slice(0, ISSUE_LIMIT).map((issue: unknown) => {
    const entry = (issue ?? {}) as { path?: unknown; message?: unknown };
    const at = Array.isArray(entry.path) ? entry.path.join(".") : "";
    const message = typeof entry.message === "string" ? entry.message : safeJson(issue);
    return oneLine(at.length === 0 ? message : `${at}: ${message}`, ISSUE_CHARS);
  });
}

/** 压成一行并截断：日志一行一条记录，换行会把一条记录劈成几行 */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 值 → 一行文本；`JSON.stringify` 给不出东西（`undefined`、循环引用）时退回 `String` */
function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
