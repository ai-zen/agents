import { z } from "zod";

export interface Procedure<In extends z.ZodType = z.ZodType, Out extends z.ZodType = z.ZodType> {
  readonly kind: "query" | "mutation" | "subscription";
  readonly input: In;
  readonly output: Out;
}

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

export type ProcedureTable = Readonly<Record<string, Procedure>>;

export type MergeTables<T extends readonly ProcedureTable[]> = T extends readonly [
  infer Head extends ProcedureTable,
  ...infer Rest extends readonly ProcedureTable[],
]
  ? Head & MergeTables<Rest>
  : unknown;

export function mergeProcedures(tables: readonly ProcedureTable[]): ProcedureTable {
  const merged: Record<string, Procedure> = {};
  for (const table of tables) {
    for (const [name, spec] of Object.entries(table)) {
      // 后到的表悄悄顶掉前面那一条，客户端与宿主会各认一张表。
      if (Object.hasOwn(merged, name)) {
        throw new Error(`过程重名：${name}（两张过程表上各有一条，后到的那一条不许悄悄覆盖）`);
      }
      merged[name] = spec;
    }
  }
  return merged;
}

type HandlerResult<P extends Procedure> = P["kind"] extends "subscription"
  ? AsyncIterable<z.infer<P["output"]>> | Promise<AsyncIterable<z.infer<P["output"]>>>
  : Promise<z.infer<P["output"]>> | z.infer<P["output"]>;

export type HandlersOf<T extends ProcedureTable> = {
  [K in keyof T]: (input: z.infer<T[K]["input"]>, ctx: HandlerContext) => HandlerResult<T[K]>;
};

export type AnyHandler = (input: never, ctx: HandlerContext) => unknown;

export type InputOf<P extends Procedure> = z.infer<P["input"]>;

export type OutputOf<P extends Procedure> = z.infer<P["output"]>;

export interface Subscribed {
  readonly settled: Promise<void>;
  stop(): void;
}

export interface MisusedVerb {
  (...args: never[]): never;
}

export type UnaryHand<P extends Procedure> = undefined extends InputOf<P>
  ? (input?: InputOf<P>) => Promise<OutputOf<P>>
  : (input: InputOf<P>) => Promise<OutputOf<P>>;

export type StreamHand<P extends Procedure> = (
  input: InputOf<P>,
  onFrame: (frame: OutputOf<P>) => void,
  onEnd?: (end?: unknown) => void,
) => Promise<Subscribed>;

export type CallerOf<P extends Procedure> = {
  readonly kind: P["kind"];
  readonly query: P["kind"] extends "query" ? UnaryHand<P> : MisusedVerb;
  readonly mutate: P["kind"] extends "mutation" ? UnaryHand<P> : MisusedVerb;
  readonly subscribe: P["kind"] extends "subscription" ? StreamHand<P> : MisusedVerb;
};

export type CallersOf<T extends ProcedureTable> = { readonly [K in keyof T]: CallerOf<T[K]> };

export interface HandlerContext {
  readonly app: import("../app/App.js").App;

  readonly signal?: AbortSignal;
}

export function borrowedSchema<T>(): z.ZodType<T> {
  return z.custom<T>((value) => typeof value === "object" && value !== null);
}
