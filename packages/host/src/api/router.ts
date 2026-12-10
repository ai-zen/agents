/** tRPC 路由器：从过程表派生，一个过程名都不手写。 */
import { initTRPC } from "@trpc/server";
import type { AnyProcedure, AnyRouter } from "@trpc/server";

import type { App, HandlerContext, ProcedureTable } from "@ai-zen/agents-sdk";

/**
 * 一条过程的实现。
 * 入参声明成 never：任何按自己那份 schema 收入参的实现都接得住它，实现表因此能原样交给路由器，
 * 不必逐个转型。过线那一刻校验过的值由路由器交进来，形状由过程表上的 schema 保证。
 */
export type Handler = (input: never, ctx: HandlerContext) => unknown;

export function buildRouter(
  app: App,
  procedures: ProcedureTable,
  handlers: Record<string, Handler>,
): AnyRouter {
  const missing = Object.keys(procedures).filter((name) => !Object.hasOwn(handlers, name));
  if (missing.length > 0) {
    throw new Error(`过程表上有名字没有对应的实现：${missing.join(", ")}`);
  }

  const t = initTRPC.context<HandlerContext>().create();
  const record: Record<string, AnyProcedure> = {};

  for (const [name, spec] of Object.entries(procedures)) {
    // 入参已经按 spec.input 校验过，这里把它交给实现；handlers[name] 的入参类型只有它自己知道
    const run = ({ input, ctx }: { input: unknown; ctx: HandlerContext }) =>
      handlers[name](input as never, ctx);
    const validated = t.procedure.input(spec.input);

    if (spec.kind === "subscription") {
      const output = spec.output;
      /**
       * 订阅的出参逐片校验：tRPC 把 `.output()` 用在整条流这个值上，对 AsyncIterable 必然校验
       * 失败，所以这一档不放 `.output()`，改在每一片出网之前校验。
       * 这里会出什么错：漏掉这一处，宿主自己拼错的片会原样出网，客户端拿到的就是一份坏数据。
       */
      record[name] = validated.subscription(async function* ({
        input,
        ctx,
      }: {
        input: unknown;
        ctx: HandlerContext;
      }) {
        const stream = await handlers[name](input as never, ctx);
        for await (const item of stream as AsyncIterable<unknown>) yield output.parse(item);
      });
      continue;
    }

    const built = validated.output(spec.output);
    // 名字原样过线：workspace.list 就是一个键，tRPC 按点分路径查表，两种写法的路径都是这一串
    record[name] = spec.kind === "query" ? built.query(run) : built.mutation(run);
  }

  return t.router(record);
}
