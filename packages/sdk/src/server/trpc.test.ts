/**
 * 路由那一层（`createHostApiRouter`）：表与实现表对不上会当场抛，失败落到线上那一帧时那六格是什么。
 *
 * 不起真端口，也不 mock 协议层：真 ws 上的那两趟由三套尺子覆盖（`acp-smoke` 与 `vslice` 都连着一台
 * 真宿主），这里用 tRPC 自己的 `createCaller` 把「一条过程怎么进、失败怎么出」钉住。
 *
 * 出网那一帧是适配器算的（`applyWSSHandler` 交不出形状时调 `getErrorShape`），而 `createCaller` 那条
 * 路不出网、不走那一层 —— 所以用例按适配器的做法算一遍：算的是同一个 `errorFormatter`，断言的是它
 * 交给线上的那几格。
 */
import { TRPC_ERROR_CODES_BY_KEY, getErrorShape } from "@trpc/server/unstable-core-do-not-import";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { Procedure, ProcedureTable } from "../link/Procedures.js";
import { procedure } from "../link/Procedures.js";
import { HostError } from "../link/hostError.js";
import { systemClock } from "../app/ports.js";
import { Credentials } from "../credential/Credentials.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { createHostApiRouter, type ConnectionContext, type Handler } from "./trpc.js";

type Router = ReturnType<typeof createHostApiRouter>;

/**
 * 现场那两格：这一层的过程没有一条真的用到根，于是给它一个空壳 —— 用例要看的是失败帧，不是业务。
 *
 * 令牌那一格给的是一串**真的**：路由器上那道闸在每一次调用上都问凭证域，而 `Credentials` 只认自己
 * 造过的那一串的摘要（造一串就会让它认得自己）。假的那一格答不出「认」这个字，下面三条就会全部
 * 落在 `auth` / `unauthorized` 上，验不到它们要验的事。
 */
const credentials = new Credentials({ store: new MemoryStore(), clock: systemClock });
const context: ConnectionContext = {
  app: { credentials } as unknown as ConnectionContext["app"],
  token: credentials.create("test").token,
};

/** 一条查过程：入参只要一个 `sessionId`，出参这里不关心 */
const history: Procedure = procedure({
  kind: "query",
  input: z.object({ sessionId: z.string() }),
  output: z.object({}),
});

/**
 * 叫一条过程，把失败原样收回来。
 *
 * `createCaller` 交回的是一棵按路径分层的对象，类型上「这个名字下面是一个可调用的口」推不出来 ——
 * 而不存在的名字正是第三条要试的那件事，只能在运行期叫。成功不是这几个用例要看的东西，于是收成一次
 * 失败就返回。
 */
async function failureOf(router: Router, name: string, input: unknown): Promise<unknown> {
  const caller = router.createCaller(context) as unknown as Record<
    string,
    (input: unknown) => Promise<unknown>
  >;
  return caller[name](input).then(
    () => undefined,
    (cause: unknown) => cause,
  );
}

/**
 * 一次失败在线上会是的那一帧。
 *
 * `path` / `type` / `input` 是适配器算这一帧时拿得到的现场，这里照它给。
 */
function frameOf(router: Router, error: unknown, path: string, input: unknown) {
  return getErrorShape({
    config: router._def._config,
    error: error as Parameters<typeof getErrorShape>[0]["error"],
    path,
    type: "query",
    input,
    ctx: context,
  });
}

describe("路由那一层", () => {
  it("表上有名字而实现表没有：当场抛，句子点名漏了哪一个", () => {
    const procedures: ProcedureTable = { "session.history": history, "session.list": history };
    const handlers: Record<string, Handler> = { "session.history": () => ({}) };

    expect(() => createHostApiRouter({ procedures, handlers })).toThrow(
      "过程表上有名字没有对应的实现：session.list",
    );
  });

  it("过程抛 HostError：那一帧的六格按分类算，句子是成品句", async () => {
    const router = createHostApiRouter({
      procedures: { "session.history": history },
      handlers: {
        "session.history": () => {
          throw new HostError("not-found", "session-missing", "会话「x」不在");
        },
      },
    });

    const input = { sessionId: "x" };
    const error = await failureOf(router, "session.history", input);
    const frame = frameOf(router, error, "session.history", input);

    // `code` 是 tRPC 表里的数字，`data.code` 是同一个码的名字：两处都得是 NOT_FOUND
    expect(frame.code).toBe(TRPC_ERROR_CODES_BY_KEY.NOT_FOUND);
    expect(frame.data.code).toBe("NOT_FOUND");
    expect(frame.data.httpStatus).toBe(404);
    expect(frame.data.hostCode).toBe("session-missing");
    expect(frame.data.hostCategory).toBe("not-found");
    // 这一条不带细节，于是 `hostDetails` 整个字段都不出现
    expect("hostDetails" in frame.data).toBe(false);
    // 句子是那一句成品，不拼前缀、也不换成 tRPC 的缺省
    expect(frame.message).toBe("会话「x」不在");
  });

  it("叫一个表上没有的名字：落进 not-found / procedure-missing", async () => {
    const router = createHostApiRouter({
      procedures: { "session.history": history },
      handlers: { "session.history": () => ({}) },
    });

    const error = await failureOf(router, "session.nope", {});
    const frame = frameOf(router, error, "session.nope", {});

    expect(frame.data.hostCode).toBe("procedure-missing");
    expect(frame.data.hostCategory).toBe("not-found");
  });
});
