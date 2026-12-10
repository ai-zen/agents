/** tRPC 路由器：从过程表派生，一个过程名都不手写。 */
import { initTRPC } from "@trpc/server";
import type { AnyProcedure, AnyRouter, TRPCDefaultErrorShape, TRPCError } from "@trpc/server";

import { HostError, internalError } from "@ai-zen/agents-sdk";
import type { App, HandlerContext, ProcedureTable } from "@ai-zen/agents-sdk";

/**
 * 一条过程的实现。
 * 入参声明成 never：任何按自己那份 schema 收入参的实现都接得住它，实现表因此能原样交给路由器，
 * 不必逐个转型。过线那一刻校验过的值由路由器交进来，形状由过程表上的 schema 保证。
 */
export type Handler = (input: never, ctx: HandlerContext) => unknown;

/**
 * 一条失败落到线上那一帧时是哪个 `HostError`。
 *
 * 实现抛的 `HostError` 原样过线，业务码与分类都留着。其余先看 tRPC 自己在边界上认出来的那三类：
 * 点名了一个没有的过程是 `not-found`，过程在而这一档动词不对是 `unsupported`，入参过不了 schema
 * 是 `invalid-params`。剩下的经 `internalError` 收成 `internal`，栈与原始对象形状因此不出网。
 * 这里会出什么错：全都落进 `internal`，客户端会把「这条路这台宿主没有」与「宿主自己炸了」当成
 * 同一件事 —— 前者该把界面上的入口关掉，后者该报一个 bug。
 */
function foldFailure(shape: TRPCDefaultErrorShape, error: TRPCError): HostError {
  const cause = error.cause ?? error;
  if (cause instanceof HostError) return cause;
  if (error.code === "NOT_FOUND") {
    return new HostError("not-found", "procedure-missing", shape.message);
  }
  if (error.code === "METHOD_NOT_SUPPORTED") {
    return new HostError("unsupported", "procedure-kind-mismatch", shape.message);
  }
  if (error.code === "BAD_REQUEST") {
    return new HostError("invalid-params", "input-invalid", shape.message);
  }
  return internalError(cause);
}

export function buildRouter(
  app: App,
  procedures: ProcedureTable,
  handlers: Record<string, Handler>,
): AnyRouter {
  const missing = Object.keys(procedures).filter((name) => !Object.hasOwn(handlers, name));
  if (missing.length > 0) {
    throw new Error(`过程表上有名字没有对应的实现：${missing.join(", ")}`);
  }

  /**
   * 过线的那一帧里有两套码：`code` 是 tRPC 自己的那个码，业务码与分类挂在 `data` 下
   * （`hostCode` / `hostCategory` / `hostDetails`）。`message` 换成成品句子，客户端拿到就能上屏。
   * 这里会出什么错：句子照 tRPC 的缺省留着（它只是原错误的 `message`，比如一句「Unexpected
   * error」），客户端只能自己按码再拼一句话，同一件事在命令行与桌面端就成了两句不同的话。
   */
  const t = initTRPC.context<HandlerContext>().create({
    errorFormatter: ({ shape, error }) => {
      const host = foldFailure(shape, error);
      return {
        ...shape,
        message: host.message,
        data: {
          ...shape.data,
          hostCode: host.code,
          hostCategory: host.category,
          ...(host.details === undefined ? {} : { hostDetails: host.details }),
        },
      };
    },
  });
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
