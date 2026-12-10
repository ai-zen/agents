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

/** 一次过程调用的现场。今天只有根；谁需要「谁连着」再加，不许提前塞 */
export interface HandlerContext {
  readonly app: import("../app/App.js").App;
}

/**
 * 借来的形状：只判「是一个对象」，字段判据留在拥有它的那一层。
 * 这里会出什么错：在这一层把字段重抄一遍，拥有它的那一层加一格就要改两处，漏改的那一处不报错，
 * 只让新加的那一格静默地过不了网。
 */
export function borrowedSchema<T>(): z.ZodType<T> {
  return z.custom<T>((value) => typeof value === "object" && value !== null);
}
