/** 线上过程：一条过程就是入参 schema、出参 schema 与它的动词。 */
import { z } from "zod";

/** 一条线上过程：过线的入参与出参就是这两份 schema，别的层不另写一份校验 */
export interface Procedure<In extends z.ZodType = z.ZodType, Out extends z.ZodType = z.ZodType> {
  readonly kind: "query" | "mutation";
  readonly input: In;
  readonly output: Out;
}

export function procedure<In extends z.ZodType, Out extends z.ZodType>(
  spec: Procedure<In, Out>,
): Procedure<In, Out> {
  return spec;
}

/** 一张过程表：过程名（带域前缀，分隔符用 `.`）到过程本身。路由器与连接面都从表派生，谁都不手写过程名 */
export type ProcedureTable = Readonly<Record<string, Procedure>>;

/**
 * 实现表：过程表上有几个名字，这里就必须有几个，一个不多一个不少；签名由过程表的 schema 推出来。
 * 这里会出什么错：过程表上添一个名字而实现表没跟上，声明了这个类型的返回值就少一个键，编译器直接报。
 */
export type HandlersOf<T extends ProcedureTable> = {
  [K in keyof T]: (
    input: z.infer<T[K]["input"]>,
    ctx: HandlerContext,
  ) => Promise<z.infer<T[K]["output"]>> | z.infer<T[K]["output"]>;
};

/** 一次过程调用的现场。今天只有根；谁需要「谁连着」再加，不许提前塞 */
export interface HandlerContext {
  readonly app: import("../app/App.js").App;
}
