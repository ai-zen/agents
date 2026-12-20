import { z } from "zod";

import type { App } from "./App.js";

export type ControllerKind = "query" | "mutation" | "subscription";

export interface CallContext {
  readonly app: App;
  readonly signal?: AbortSignal;
}

type CallResult<Kind extends ControllerKind, Out extends z.ZodType> = Kind extends "subscription"
  ? AsyncIterable<z.infer<Out>> | Promise<AsyncIterable<z.infer<Out>>>
  : z.infer<Out> | Promise<z.infer<Out>>;

export interface ControllerEntry<
  In extends z.ZodType = z.ZodType,
  Out extends z.ZodType = z.ZodType,
  Kind extends ControllerKind = ControllerKind,
> {
  readonly kind: Kind;
  readonly input: In;
  readonly output: Out;
  readonly call: (input: z.infer<In>, ctx: CallContext) => CallResult<Kind, Out>;
}

export type Controller = Readonly<Record<string, ControllerEntry>>;

export function query<In extends z.ZodType, Out extends z.ZodType>(
  input: In,
  output: Out,
  call: (input: z.infer<In>, ctx: CallContext) => z.infer<Out> | Promise<z.infer<Out>>,
): ControllerEntry<In, Out, "query"> {
  return { kind: "query", input, output, call };
}

export function mutation<In extends z.ZodType, Out extends z.ZodType>(
  input: In,
  output: Out,
  call: (input: z.infer<In>, ctx: CallContext) => z.infer<Out> | Promise<z.infer<Out>>,
): ControllerEntry<In, Out, "mutation"> {
  return { kind: "mutation", input, output, call };
}

export function subscription<In extends z.ZodType, Out extends z.ZodType>(
  input: In,
  output: Out,
  call: (
    input: z.infer<In>,
    ctx: CallContext,
  ) => AsyncIterable<z.infer<Out>> | Promise<AsyncIterable<z.infer<Out>>>,
): ControllerEntry<In, Out, "subscription"> {
  return { kind: "subscription", input, output, call };
}

export function borrowedSchema<T>(): z.ZodType<T> {
  return z.custom<T>((value) => typeof value === "object" && value !== null);
}

export function controllersByName(
  controllers: readonly Controller[],
): Map<string, ControllerEntry> {
  const entries = new Map<string, ControllerEntry>();
  for (const controller of controllers) {
    for (const [name, entry] of Object.entries(controller)) {
      if (entries.has(name)) {
        throw new Error(`控制器名重了：${name}（有两条控制器声明了同一个名字）`);
      }
      entries.set(name, entry);
    }
  }
  return entries;
}
