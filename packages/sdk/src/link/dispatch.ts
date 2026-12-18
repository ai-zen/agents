/**
 * 进程内的那一个「按名字调过程」：把「名字 + 动词」翻成一次直接调用，不经任何传输。
 *
 * 为什么要它：出口有两颗 —— tRPC/ws 那一颗与 ACP/stdio 那一颗 —— 而同一条过程在两个出口上必须是
 * 同一件事。因此这一份的表、入参校验、出参校验与失败分类都照 `server/trpc.ts` 摆（那一份是线上的
 * 参照），不另立一套：
 *
 * - 表取自 `mergeProcedures(coreProcedures, app.routes.list())`，与路由器用的是同一个函数，因此重名
 *   在两个出口上报的是同一句错；
 * - 实现取自 `{...coreHandlers(app), ...(extra ?? {}), ...app.routes.handlers()}`，后并的盖先并的，
 *   与 `listen` 那两行的顺序一致（`server/trpc.ts:316-320`）；
 * - 表上有名字而实现表没跟上时，`createHostApiRouter` 当场抛，这一份也在同一处抛同一句话 —— 因为
 *   等到客户端撞上才知道，就分不清是「没这一条」还是「没装那一个域」；
 * - 入参与出参都用表上那两份 schema 验一遍（订阅每一片都验），因为那是线上唯一的校验出处；
 * - 失败折成 `HostError`（本来就是 `HostError` 的原样上抛，其余经 `internalError` 折成 `internal`），
 *   与线上 `foldFailure` 的结论一致。
 *
 * 这一份**没有令牌闸**：线上那道 `gate`（`server/trpc.ts:211`）判的是「这条连接交上来的令牌认不认」，
 * 而进程内没有连接、没有握手帧、也没有令牌可交 —— 调用方与宿主在同一个权限边界里（同一个进程），
 * 因此这里不装那道闸，也不要有人来补一道。
 *
 * 名字与线上一样不分档：拿 `query` 叫一条 `mutation` 时，tRPC 的路由是一条路径一个动词，所以线上
 * 答的是 `NOT_FOUND`；这一份照同一个结论（`not-found` / `procedure-missing`），只在句子里说清是动词
 * 拿错了。两个出口对同一次错答同一个码，读的一方就不必按出口分支。
 *
 * 这里会出什么错：如果两个出口各自并一次表，那么一边并了插件登记的那几条、另一边漏了，同一条过程
 * 就会在一个出口上「没有这一条」而在另一个上好好的。所以表只在这一处并，两颗出口都从这里取。
 */
import type { App } from "../app/App.js";
import { coreHandlers, coreProcedures } from "./coreProcedures.js";
import { HostError, internalError } from "./hostError.js";
import {
  mergeProcedures,
  type AnyHandler,
  type Procedure,
  type ProcedureTable,
} from "./Procedures.js";
import type { HostStream, HostStreamEnd } from "./stream.js";

/** 进程内的调用口：三档动词，按过程名叫。它与一条连接上那三格同形，只是把传输换成了就地 */
export interface HostDispatch {
  query(name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
  mutate(name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
  /**
   * 挂一条流：`onFrame` 收一片（已按表上那份 schema 验过），收场时叫一次 `onEnd`。交回的那一格带
   * `settled` 与 `ended`，语义与 `link/stream.ts` 里那两个类型逐格相同 —— 按过程名挂流的地方都只认
   * 这两个类型，不认它是怎么挂上去的。
   */
  subscribe(
    name: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end: HostStreamEnd) => void,
  ): Promise<HostStream>;
}

/** 三档的中文说法与动词名：句子要说得像人话，也要说清该用哪一个动词 */
const SAID: Readonly<Record<Procedure["kind"], string>> = {
  query: "查询",
  mutation: "改动",
  subscription: "订阅",
};
const VERB: Readonly<Record<Procedure["kind"], string>> = {
  query: "query",
  mutation: "mutate",
  subscription: "subscribe",
};

/**
 * 拿到一张进程内的调用口。
 *
 * `extra` 是调用方要盖掉的那几格实现：今天只有一处 —— `host.shutdown` 的实现归 tRPC 那一颗出口，
 * 因为只有它手上有「请这台进程退」那一格能力。
 *
 * 表在**这一趟调用里**建，而不是在模块加载时建：用户插件是 `App.start()` 里由 `plugins.start()` 装的，
 * 它们的 `app.routes.register` 发生在那一拍之后；如果在装配期就把表定死，用户插件登记的那几条过程就
 * 不在表上。`listen` 那一侧也是起来之后才建路由的（`cli.ts` 的 `serve`），两张表因此对齐。
 */
export function hostDispatchOf(app: App, extra?: Readonly<Record<string, AnyHandler>>): HostDispatch {
  const procedures = mergeProcedures(coreProcedures, app.routes.list());
  const handlers: Record<string, AnyHandler> = {
    ...coreHandlers(app),
    ...(extra ?? {}),
    ...app.routes.handlers(),
  };
  const missing = Object.keys(procedures).filter((name) => !Object.hasOwn(handlers, name));
  if (missing.length > 0) {
    throw new Error(`过程表上有名字没有对应的实现：${missing.join(", ")}`);
  }

  /** 查与改共用这一趟：认表 → 验入参 → 调实现 → 验出参 */
  const unary = async (
    verb: "query" | "mutation",
    name: string,
    input: unknown,
    signal: AbortSignal | undefined,
  ): Promise<unknown> => {
    const spec = specOf(procedures, name, verb);
    const given = parseInput(name, spec, input);
    const ctx = signal === undefined ? { app } : { app, signal };
    let answer: unknown;
    try {
      answer = await handlers[name]!(given as never, ctx);
    } catch (cause) {
      throw foldFailure(cause);
    }
    return parseOutput(name, spec, answer);
  };

  return {
    query: (name, input, signal) => unary("query", name, input, signal),
    mutate: (name, input, signal) => unary("mutation", name, input, signal),

    /**
     * 订阅：把那条 `async function*` 就地拉起来。
     *
     * 这里不做任何「谁先谁后」的仲裁，因为订阅本身不起执行 —— 一段会话只有一趟外循环（在活物里），
     * 几条订阅挂上去各自收到同一批片（`session/updates.ts:420` 那一段说的就是这件事）。这一层只负责
     * 把实现交回来的片一层层验过、交出去。
     */
    async subscribe(name, input, onFrame, onEnd): Promise<HostStream> {
      const spec = specOf(procedures, name, "subscription");
      const given = parseInput(name, spec, input);

      // 实现表那一档允许同步交一条流，也允许交一句 promise，因此这里统一 await 一次
      let iterable: AsyncIterable<unknown>;
      try {
        const produced = handlers[name]!(given as never, { app });
        iterable = (await produced) as AsyncIterable<unknown>;
      } catch (cause) {
        throw foldFailure(cause);
      }
      const iteratorOf = (iterable as Partial<AsyncIterable<unknown>> | undefined)?.[
        Symbol.asyncIterator
      ];
      if (typeof iteratorOf !== "function") {
        throw internalError(new Error(`「${name}」是一条订阅，而它的实现没有交回一条流`));
      }
      const iterator = iteratorOf.call(iterable);

      /** 这一条流收场了没有：自然跑完、抛了、我们自己 `stop`，三条路都经 `finish`，因此只走一次 */
      let ended = false;
      let settle: () => void = () => {};
      const settled = new Promise<void>((resolve) => {
        settle = resolve;
      });

      /**
       * 收场：解开 `settled`、把 `ended` 置真、再把那一句交给 `onEnd`。
       *
       * `outcome` 是 `undefined` 的情形只可能是我们自己叫的 `stop()`，而那次收场是这一侧要的，
       * 因此不往上叫（与 ws 那一路的 `end` 同一个口径）。
       */
      const finish = (outcome: HostStreamEnd | undefined): void => {
        if (ended) return;
        ended = true;
        settle();
        if (outcome !== undefined) onEnd(outcome);
      };

      /**
       * 后台那一趟：一片一片取、一片一片验、一片一片交。
       *
       * `settled` 在**第一片到手**那一刻解开（如果头一次 `next()` 就收场，那就在收场那一刻解开）。
       * 这个时刻与线上那一侧的「对端对这条流有过一次答复」是同一个：`session.update` 的生成器第一件
       * 事是等一段活物，等到了就说明这一段真的挂上了；等不到就是当场收场，所以等 `settled` 的人不会
       * 一直挂在那里。
       */
      void (async () => {
        try {
          for (;;) {
            const step = await iterator.next();
            // 自己 `stop` 过之后，这一片与后面那些都不算数（`finish` 已经跑过了）
            if (ended) return;
            if (step.done === true) {
              finish({ kind: "completed" });
              return;
            }
            onFrame(parseOutput(name, spec, step.value));
            settle();
          }
        } catch (cause) {
          finish({ kind: "lost", cause: foldFailure(cause) });
        }
      })();

      return {
        settled,
        get ended(): boolean {
          return ended;
        },
        /**
         * 停：先把这一条收掉（此后一片都不再交上去），再叫生成器自己收尾 —— `sessionUpdates` 的
         * `finally` 就是在那儿把监听摘干净的，这与线上那一侧 `subscription.stop` 叫的是同一个
         * `return()`。
         *
         * 当生成器挂在一个 `await` 上时，`return()` 要等它下一次醒来才真的跑到底。因此「已经停了」
         * 的判据是上面那两个开关（`ended` 与 `onFrame` 之前那一格），而不是 `return()` 的 promise。
         */
        stop(): void {
          finish(undefined);
          const closing = iterator.return?.();
          if (closing !== undefined) void Promise.resolve(closing).catch(() => {});
        },
      };
    },
  };
}

/**
 * 表上那一条：名字不在表上、或者动词拿错，两种情形都落到「过程表上没有这一条」，因为线上那一侧
 * 只有一个码可答（tRPC 的路由是一条路径一个动词），而这一份要与它答同一个码。
 */
function specOf(procedures: ProcedureTable, name: string, verb: Procedure["kind"]): Procedure {
  const spec = procedures[name];
  if (spec === undefined) {
    throw new HostError("not-found", "procedure-missing", `过程表上没有这一条：${name}`, {
      procedure: name,
    });
  }
  if (spec.kind !== verb) {
    throw new HostError(
      "not-found",
      "procedure-missing",
      `过程表上没有这一条：「${name}」是一条${SAID[spec.kind]}，要拿 ${VERB[spec.kind]} 叫它（拿 ${VERB[verb]} 叫，那边答的是「没有这条路」）`,
      { procedure: name },
    );
  }
  return spec;
}

/**
 * 入参：验不过就是「这一次调用的入参不成立」，而这是调用方给错了东西 —— 与线上把 `BAD_REQUEST`
 * 折成的那一格（`invalid-params` / `input-invalid`）是同一格。
 */
function parseInput(name: string, spec: Procedure, input: unknown): unknown {
  const parsed = spec.input.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new HostError(
    "invalid-params",
    "input-invalid",
    `这一次调用的入参不成立：「${name}」的入参过不了表上那一份校验：${issuesOf(parsed.error)}`,
    { procedure: name, issues: parsed.error.issues },
  );
}

/**
 * 出参：验不过说明表与实现漂了，那是这一侧自己的事，因此按 `internal` 折 —— 与线上 `.output()` 抛出
 * 来那一路（`INTERNAL_SERVER_ERROR`）是同一个结论，不是「调用方给错了东西」。
 */
function parseOutput(name: string, spec: Procedure, value: unknown): unknown {
  const parsed = spec.output.safeParse(value);
  if (parsed.success) return parsed.data;
  throw internalError(new Error(`「${name}」的出参过不了表上那一份校验：${issuesOf(parsed.error)}`));
}

/** 实现抛出来的那一个：`HostError` 原样上抛（分类与成品句都是它自己写好的），其余一律折成 `internal` */
function foldFailure(cause: unknown): HostError {
  return cause instanceof HostError ? cause : internalError(cause);
}

/**
 * zod 那几处不合的原话：路径写成 `messages.0.content` 这样才指得准，整体不合的那一种 `path` 是空数组，
 * 因此写成「整体」。这一份与 `server-client/hostApi.ts` 的 `issuesOf` 是同一条口径 —— 同一件事在两个
 * 出口上要说同一句话。
 */
function issuesOf(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  return error.issues
    .map(
      (issue) =>
        `${issue.path.length === 0 ? "整体" : issue.path.map(String).join(".")}：${issue.message}`,
    )
    .join("；");
}
