/**
 * 失败出网那一层的验收：宿主自己那个码原样跟着出去、tRPC 那个码照旧写着、渲染好的句子与结构化
 * 事实一个不少；非 `HostError` 的那几类各自认得出来，原文跟着出网（栈不出去）。
 *
 * 这一份测的是「客户端拿到的那一帧长什么样」，所以照 tRPC 的调用次序造输入：一次调用抛出的东西
 * 先被它包成一个 `TRPCError`（原物只剩在 `cause` 里），格式化这一层再从 `cause` 把它认回来。
 *
 * 输出校验那一条不手搓：拿真的 `initTRPC` + 真的 `.output()` 跑一次，让 tRPC 自己造那个
 * `TRPCError`。手搓的话，钉住的是我们以为 tRPC 会说的话；真跑的话，钉住的是它现在说的话 ——
 * 它哪天改了那句 `Output validation failed`，红的是这条用例。
 */

import { AgentError } from "@ai-zen/agents-core";
import {
  TRPCError,
  getErrorShape,
  type AnyTRPCRouter,
  type TRPC_ERROR_CODE_KEY,
} from "@trpc/server";
import { TRPC_ERROR_CODES_BY_KEY } from "@trpc/server/rpc";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { HostError, type ErrorCode } from "../../infra/errors.js";
import { createTranslator } from "../i18n/index.js";
import { createTrpc } from "./trpc.js";
import { failureLog, hostErrorFormatter, type FailureShape } from "./errors.js";

const t = createTranslator(() => "zh");

/** 一帧里能读出结论的那几格（形状从格式化函数自己的签名上取，不在用例里再描一遍） */
type Wire = FailureShape;

/** 一次 resolver 抛出 → tRPC 包一层 → 格式化那一层重建出来的那一帧 */
function wireOf(thrown: unknown, path = "session.rewind"): Wire {
  return hostErrorFormatter(t)({
    error: new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "x", cause: thrown }),
    path,
  });
}

/** 非 `HostError` 的那一支：它一定有 `original`，没有 `details` */
function otherWire(thrown: unknown): Wire & { data: { original: string } } {
  return wireOf(thrown) as Wire & { data: { original: string } };
}

/**
 * 真 tRPC 跑一次，交回客户端会收到的那一帧。
 *
 * `getErrorShape` 是 tRPC 自己出网前用的那一步：已经格式化过的错误它直接交回那一帧，所以这里拿到
 * 的就是在线上一模一样的东西。
 */
async function realFrame(
  router: AnyTRPCRouter,
  call: () => Promise<unknown>,
  path: string,
): Promise<FailureShape> {
  try {
    await call();
  } catch (error) {
    return getErrorShape({
      config: (router as unknown as { _def: { _config: never } })._def._config,
      error: error as TRPCError,
      type: "query",
      path,
      input: undefined,
      ctx: undefined,
    }) as FailureShape;
  }
  throw new Error("这一次调用本该失败");
}

describe("hostErrorFormatter：宿主自己的码跟着出网", () => {
  it("data.hostCode 是宿主那个码，data.code 仍是 tRPC 那个码", () => {
    const shape = wireOf(
      new HostError("busy", "这段会话还在跑，等它停下来再撤回", {
        entity: "session",
        sessionId: "s1",
      }),
    );

    expect(shape.data).toMatchObject({
      hostCode: "busy",
      code: "CONFLICT",
      path: "session.rewind",
      details: { entity: "session", sessionId: "s1" },
    });
    // 那句是宿主按语言渲染好的成品，原样出网
    expect(shape.message).toBe("这段会话还在跑，等它停下来再撤回");
    expect(shape.code).toBe(TRPC_ERROR_CODES_BY_KEY.CONFLICT);
  });

  it("busy 与 conflict 在 data.code 上是同一个码，在 data.hostCode 上分得开", () => {
    const busy = wireOf(new HostError("busy", "等一下"));
    const conflict = wireOf(new HostError("conflict", "等一下"));

    expect(busy.data.code).toBe(conflict.data.code);
    expect(busy.data.hostCode).toBe("busy");
    expect(conflict.data.hostCode).toBe("conflict");
  });

  it("八个码各带各的 hostCode，tRPC 那一格是它们的对应值（八个落到七个上）", () => {
    const expected: Record<ErrorCode, TRPC_ERROR_CODE_KEY> = {
      not_found: "NOT_FOUND",
      invalid_params: "BAD_REQUEST",
      conflict: "CONFLICT",
      busy: "CONFLICT",
      unsupported: "NOT_IMPLEMENTED",
      config_invalid: "PRECONDITION_FAILED",
      not_available: "NOT_FOUND",
      unauthorized: "UNAUTHORIZED",
    };

    for (const [hostCode, trpcCode] of Object.entries(expected) as [
      ErrorCode,
      TRPC_ERROR_CODE_KEY,
    ][]) {
      const shape = wireOf(new HostError(hostCode, "x"));
      expect(shape.data.hostCode).toBe(hostCode);
      expect(shape.data.code).toBe(trpcCode);
    }
  });

  it("宿主自己那句话不再套一层包装，`details` 原样带出去", () => {
    // `HostError.message` 已经是渲染好的句子，这里补上原文没有意义：两句一模一样，只是多一格
    const shape = wireOf(new HostError("config_invalid", "配置里没有 id 为 m1 的模型", { a: 1 }));
    expect(shape.message).toBe("配置里没有 id 为 m1 的模型");
    expect(shape.data).not.toHaveProperty("original");
    expect(shape.data.details).toEqual({ a: 1 });
  });
});

describe("hostErrorFormatter：不是 HostError 的那几类各长得出来", () => {
  it("宿主自己的运行事故：句子带原文，`original` 与 `errorName` 都在，栈不出网", () => {
    const shape = otherWire(new TypeError("Cannot read properties of undefined (reading 'id')"));

    expect(shape.data.hostCode).toBe("internal");
    expect(shape.data.errorName).toBe("TypeError");
    expect(shape.data.original).toBe("Cannot read properties of undefined (reading 'id')");
    expect(shape.message).toBe(
      "宿主内部出错，这次调用没有完成：Cannot read properties of undefined (reading 'id')",
    );
    // 栈只进日志：出网的那一帧里一个字都不该有
    expect(JSON.stringify(shape)).not.toContain("at ");
    expect(shape.data).not.toHaveProperty("stack");
  });

  it("没有 `cause` 的包装错误：原文取 tRPC 那一层的 message", () => {
    const shape = hostErrorFormatter(t)({
      error: new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "unexpected" }),
      path: "session.list",
    });

    expect(shape.data.hostCode).toBe("internal");
    expect(shape.data.original).toBe("unexpected");
    expect(shape.data.path).toBe("session.list");
  });

  it("下游没成：core 的 AgentError 与挂着 HTTP 状态的错都归到 downstream", () => {
    const fromAgent = otherWire(
      new AgentError("request-failed", "HTTP 500: the endpoint is down"),
    );
    expect(fromAgent.data.hostCode).toBe("downstream");
    expect(fromAgent.data.original).toBe("HTTP 500: the endpoint is down");
    expect(fromAgent.message).toBe("下游那一步没成：HTTP 500: the endpoint is down");

    const fromHttp = otherWire(
      Object.assign(new Error("401 Incorrect API key provided"), { status: 401 }),
    );
    expect(fromHttp.data.hostCode).toBe("downstream");
  });
});

describe("hostErrorFormatter：tRPC 那两道边界（真调用，不手搓）", () => {
  /** 一道只有两条 procedure 的 router：它们的唯一工作是出错 */
  const api = createTrpc(t);
  const router = api.router({
    /** 出来的东西不合 `.output()` 声明的形状 —— 就是 `/sessions` 那次事故 */
    contract: api.procedure
      .output(z.object({ rows: z.array(z.object({ nameSource: z.enum(["default", "auto"]) })) }))
      .query(() => ({ rows: [{ nameSource: "legacy" as "default" }] })),
    fails: api.procedure
      .output(z.string())
      .query(() => {
        throw new TypeError("boom");
      }),
  });

  it("输出校验失败认得出来：hostCode 是 output_invalid，不是「宿主内部 bug」", async () => {
    const frame = await realFrame(
      router,
      () => router.createCaller({}).contract(),
      "session.list",
    );

    expect(frame.data.hostCode).toBe("output_invalid");
    expect(frame.data.errorName).toBe("ZodError");
    // 「哪一格不对」在 issues 里，是 `路径: 那句话` 的样子
    expect(frame.data.issues?.[0]).toBe(
      'rows.0.nameSource: Invalid option: expected one of "default"|"auto"',
    );
    // 上屏那句用最具体的那一条，而不是整份 issues 的 JSON
    expect(frame.message).toContain("rows.0.nameSource: Invalid option");
    expect(frame.message).toContain("不符合契约");
    // 原文照样留着（压成一行），它是整份 issues 的 JSON
    expect(frame.data.original).toContain('"path": [ "rows", 0, "nameSource" ]');
  });

  it("一个普通异常不会被认成输出校验失败，它与前者在最外层分得开", async () => {
    const frame = await realFrame(
      router,
      () => router.createCaller({}).fails(),
      "session.fails",
    );

    expect(frame.data.hostCode).toBe("internal");
    expect(frame.data.original).toBe("boom");
    expect(frame.data.hostCode).not.toBe("output_invalid");
  });

  it("入参在边界上被拒：hostCode 是 input_invalid，原文说的是哪个字段不对", async () => {
    const framed = api.router({
      needs: api.procedure
        .input(z.object({ sessionId: z.string() }))
        .output(z.string())
        .query(({ input }) => input.sessionId),
    });

    const frame = await realFrame(
      framed,
      // 少给一格：调用方的字段不对，不是宿主内部出了事
      () => framed.createCaller({}).needs({} as { sessionId: string }),
      "session.needs",
    );

    expect(frame.data.hostCode).toBe("input_invalid");
    expect(frame.data.code).toBe("BAD_REQUEST");
    expect(frame.code).toBe(TRPC_ERROR_CODES_BY_KEY.BAD_REQUEST);
    expect(frame.data.issues?.[0]).toContain("sessionId");
    expect(frame.message).toContain("sessionId");
    expect(frame.message).toContain("入参不合法");
  });
});

describe("failureLog：日志那一行留得下原文与栈", () => {
  it("原始错误（含 cause 链与 stack）进了 detail，不只一句 message", () => {
    const inner = new Error("connect ECONNREFUSED 127.0.0.1:8790", { cause: undefined });
    const outer = new Error("Session write failed", { cause: inner });
    const logged = failureLog({
      error: new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "x", cause: outer }),
      type: "mutation",
      path: "session.create",
      input: { workspaceId: "w1", agentId: "default" },
    });

    expect(logged.level).toBe("error");
    expect(logged.detail).toMatchObject({
      type: "mutation",
      path: "session.create",
      hostCode: "internal",
      code: "INTERNAL_SERVER_ERROR",
      input: '{"workspaceId":"w1","agentId":"default"}',
    });

    const error = logged.detail["error"] as Record<string, unknown>;
    expect(error["message"]).toBe("Session write failed");
    expect(String(error["stack"])).toContain("Session write failed");
    const cause = error["cause"] as Record<string, unknown>;
    expect(cause["message"]).toBe("connect ECONNREFUSED 127.0.0.1:8790");
    expect(String(cause["stack"])).toContain("ECONNREFUSED");
  });

  it("错误自己身上的标量（code / status / errno）不会丢", () => {
    const sqlite = Object.assign(new Error("database is locked"), {
      code: "ERR_SQLITE_ERROR",
      errcode: 5,
    });
    const logged = failureLog({
      error: new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: sqlite }),
      path: "session.list",
    });

    expect(logged.detail["error"]).toMatchObject({
      name: "Error",
      message: "database is locked",
      code: "ERR_SQLITE_ERROR",
      errcode: 5,
    });
  });

  it("输出校验那一行有自己的固定说法，与「宿主内部炸了」分得开", () => {
    const logged = failureLog({
      error: new TRPCError({
        message: "Output validation failed",
        code: "INTERNAL_SERVER_ERROR",
        cause: new z.ZodError([]),
      }),
      path: "session.list",
    });

    expect(logged.message).toBe("tRPC call rejected at the output boundary");
    expect(logged.detail["hostCode"]).toBe("output_invalid");
  });

  it("宿主自己拒的那些不是事故：警告一档，也是同一个前缀", () => {
    const logged = failureLog({
      error: new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        cause: new HostError("not_found", "找不到 id 为 s1 的会话", { entity: "session" }),
      }),
      path: "session.open",
    });

    expect(logged.level).toBe("warn");
    expect(logged.message).toBe("tRPC call refused: not_found");
    expect(logged.detail["hostCode"]).toBe("not_found");
  });
});
