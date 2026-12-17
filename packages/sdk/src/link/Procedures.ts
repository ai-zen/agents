/** 线上过程：一条过程就是入参 schema、出参 schema 与它的动词。 */
import { z } from "zod";

/** 一条线上过程：过线的入参与出参就是这两份 schema，别的层不另写一份校验 */
export interface Procedure<In extends z.ZodType = z.ZodType, Out extends z.ZodType = z.ZodType> {
  readonly kind: "query" | "mutation" | "subscription";
  readonly input: In;
  readonly output: Out;
}

/**
 * 一条过程。`kind` 保留调用处写的那一个字面量：路由器按它分档，实现表的签名也按它分档。
 * 这里会出什么错：返回值统一成 `Procedure`，`kind` 就退化成三档的并集，「这一条是订阅」这件事
 * 在类型上问不出来，实现与路由都只能靠运行期的字符串猜。
 */
export function procedure<
  In extends z.ZodType,
  Out extends z.ZodType,
  Kind extends Procedure["kind"],
>(spec: {
  readonly kind: Kind;
  readonly input: In;
  readonly output: Out;
}): { readonly kind: Kind; readonly input: In; readonly output: Out } {
  return spec;
}

/** 一张过程表：过程名（带域前缀，分隔符用 `.`）到过程本身。路由器与连接面都从表派生，谁都不手写过程名 */
export type ProcedureTable = Readonly<Record<string, Procedure>>;

/**
 * 合并过程表：核心表在前，插件登记进来的几张按登记次序在后（`TRD.md` §9）。
 *
 * 重名当场抛。后到的那一条 quietly 顶掉前面那一条的话，「这一条过程归谁」就说不清了 —— 客户端调到的
 * 是其中一份，宿主答的是另一份，而两边都觉得自己在跑表上那一条。
 *
 * 两处都用这一份：路由器（`server/trpc.ts`）与客户端那一侧的调用口（`server-client/hostApi.ts`）。
 * 各写一份的话，同一张表在两头能合出两种结果 —— 重名在一头抛、在另一头悄悄顶掉。
 */
export function mergeProcedures(
  core: ProcedureTable,
  routes: readonly ProcedureTable[],
): ProcedureTable {
  const merged: Record<string, Procedure> = { ...core };
  for (const table of routes) {
    for (const [name, spec] of Object.entries(table)) {
      if (Object.hasOwn(merged, name)) {
        throw new Error(
          `过程重名：${name}（核心表与插件登记的表上各有一条，后到的那一条不许悄悄覆盖）`,
        );
      }
      merged[name] = spec;
    }
  }
  return merged;
}

/**
 * 一条过程的实现在线上是什么：订阅交回一条流，路由器逐片发出去；其余两档交回一个值。
 * 这里会出什么错：订阅那一档也照「交回一个值」写，实现只能在整趟跑完之后交一次，订阅就退化成
 * 一次性返回 —— 而过程表上它还是订阅，客户端等的是流。
 */
type HandlerResult<P extends Procedure> = P["kind"] extends "subscription"
  ? AsyncIterable<z.infer<P["output"]>> | Promise<AsyncIterable<z.infer<P["output"]>>>
  : Promise<z.infer<P["output"]>> | z.infer<P["output"]>;

/**
 * 实现表：过程表上有几个名字，这里就必须有几个，一个不多一个不少；签名由过程表的 schema 推出来。
 * 这里会出什么错：过程表上添一个名字而实现表没跟上，声明了这个类型的返回值就少一个键，编译器直接报。
 */
export type HandlersOf<T extends ProcedureTable> = {
  [K in keyof T]: (input: z.infer<T[K]["input"]>, ctx: HandlerContext) => HandlerResult<T[K]>;
};

/**
 * 一份实现表里任意一条的形状：入参按具体那条推，所以这里用 `never` 接（协变那一侧是安全的），
 * 出参交回什么都行 —— 真正约束它的是 {@link HandlersOf}，那里一格都少不得。
 *
 * 它只为一件事存在：登记表要能把「一张表 + 它的实现」放在一起，而表与实现的类型在登记那一刻才配对。
 */
export type AnyHandler = (input: never, ctx: HandlerContext) => unknown;

/**
 * 一条过程在**调用方**那一眼里的样子：实现表那一侧是 {@link HandlersOf}，这一侧是下面这一组。
 * 两边都从同一张表推，谁都不手写过程名，也不手写某一格的类型。
 */

/** 一条过程的入参那一格：从表上那份 schema 推出来 */
export type InputOf<P extends Procedure> = z.infer<P["input"]>;

/**
 * 一条过程的出参那一格。订阅那一档上它是**一片**：一条流上会有很多片，`onFrame` 每次收的是其中
 * 一片，不是整条流攒完之后的那一个值。
 * 这里会出什么错：把订阅的出参写成「一个 Promise 的整条流」，读的一方就会去等一次「流结束了」的
 * 答复，而线上从来没有那一条 —— 那一片一片来的东西被当成一个会到齐的值。
 */
export type OutputOf<P extends Procedure> = z.infer<P["output"]>;

/**
 * 一条挂着的流：`stop()` 之后不再有片；`settled` 是对端对这条流有过一次答复（挂上了，或者当场
 * 收场了）—— 等它不是等成功，失败照旧由 `onEnd` 说。
 * 与传输那一侧交回的那一格同形（`HostTransport.subscribe` 的返回值），调用口原样交出去。
 */
export interface Subscribed {
  readonly settled: Promise<void>;
  stop(): void;
}

/**
 * 拿错动词的那一格：这一条不是查、不是改、也不是订。参数类型是 `never`，于是带参的调用在**类型上**
 * 就编不过（`kind: "query"` 的名字去 `.mutate(...)`）。
 * 为什么留成一个可调用的形状、而不是干脆不写这一格：不写的话，错的那一行报的是「这个名字下面没有
 * `mutate`」，读起来像是过程表少了一条；留成这一格，报的是「这一格收不了参数」—— 事实是动词拿错了。
 */
export interface MisusedVerb {
  (...args: never[]): never;
}

/**
 * 查与改那一档：给一份入参，等一个出参。
 *
 * 入参那一格**收得下 `undefined`** 的时候（`z.optional` 过的入参 —— 今天只有 `settings.get` 那一格），
 * 参数就写可选：一个参数都不传与传 `undefined` 在 schema 上是同一件事，而写成「必给一个参数」会让
 * 一个参数都不传的调用方（`cli` 的 `api["settings.get"].query()`）当场编不过 —— 那本来是合法的调用。
 */
export type UnaryHand<P extends Procedure> = undefined extends InputOf<P>
  ? (input?: InputOf<P>) => Promise<OutputOf<P>>
  : (input: InputOf<P>) => Promise<OutputOf<P>>;

/**
 * 订阅那一档：挂上之后一片一片交回，收场叫一次 `onEnd`，交回一个能停下的把手。
 *
 * `onEnd` 的语义不在这里定：它是传输那一侧的事实（本仓 `packages/sdk/src/server-client/hostClient.ts` 那一份
 * 是「对端报错、对端跑完、宿主没了都叫一次，自己 `stop()` 的那一次不叫」）。这一层只把回调往下递 ——
 * 另立一套的话，同一个收场在两层里会有两种说法。
 */
export type StreamHand<P extends Procedure> = (
  input: InputOf<P>,
  onFrame: (frame: OutputOf<P>) => void,
  onEnd?: (end?: unknown) => void,
) => Promise<Subscribed>;

/**
 * 一条过程在调用方那一眼里：`kind` 留着表上那个字面量，三个动词只有与自己那一档相符的那个能叫。
 * `kind` 留着字面量是这一格的全部意义 —— 收成三档的并集，「拿 `kind: "query"` 的名字去 `mutate`」
 * 就只能在运行期由对端回一句「这条路没有这个动词」，而那时候请求已经发出去了。
 */
export type CallerOf<P extends Procedure> = {
  readonly kind: P["kind"];
  readonly query: P["kind"] extends "query" ? UnaryHand<P> : MisusedVerb;
  readonly mutate: P["kind"] extends "mutation" ? UnaryHand<P> : MisusedVerb;
  readonly subscribe: P["kind"] extends "subscription" ? StreamHand<P> : MisusedVerb;
};

/**
 * 调用口：整张表按名字索引，每一条的形状按它自己那份 schema 推。
 * 客户端于是写 `api["session.history"].query({ sessionId })` —— 名字是表的键，抄错一个字符串就在
 * 编译期红，而不是等宿主回一句 `procedure-missing` 再猜是不是拼错了。
 */
export type CallersOf<T extends ProcedureTable> = { readonly [K in keyof T]: CallerOf<T[K]> };

/**
 * 一次过程调用的现场：根，以及「这一次调用还有没有人要」。
 *
 * `signal` 由过线那一层交进来（`router.ts` 从 tRPC 的 resolver 选项取，它说的是「客户端取消或断开」），
 * 这一层只往下递，不自己判：谁要停就把这个信号交给自己起的活儿。缺省不给，因此「没收过信号」这件
 * 事在类型上是可能的 —— 就地跑在调用栈里的调用方（自验脚本、将来的进程内调用）没有连接可断。
 */
export interface HandlerContext {
  readonly app: import("../app/App.js").App;
  /** 客户端取消或断开时中止；没有连接可断的调用方不给 */
  readonly signal?: AbortSignal;
}

/**
 * 借来的形状：只判「是一个对象」，字段判据留在拥有它的那一层。
 * 这里会出什么错：在这一层把字段重抄一遍，拥有它的那一层加一格就要改两处，漏改的那一处不报错，
 * 只让新加的那一格静默地过不了网。
 */
export function borrowedSchema<T>(): z.ZodType<T> {
  return z.custom<T>((value) => typeof value === "object" && value !== null);
}
