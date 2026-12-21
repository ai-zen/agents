import type {
  AnyProcedure,
  AnySubscriptionProcedure,
  inferProcedureInput,
  inferProcedureOutput,
  inferSubscriptionOutput,
} from "@trpc/server";
import type { z } from "zod";

import { builtinRoutes } from "../plugins/trpc/routes/index.js";
import type { HostRoutes } from "../plugins/trpc/t.js";
import type { HostConnection, HostStream, HostStreamEnd } from "./hostClient.js";

export type HostApiRoutes = readonly HostRoutes[];

type Merged<T extends readonly HostRoutes[]> = T extends readonly [
  infer Head extends HostRoutes,
  ...infer Rest extends readonly HostRoutes[],
]
  ? Head & Merged<Rest>
  : unknown;

export type HostApiOf<Routes extends HostApiRoutes = readonly []> = CallersOf<
  Merged<typeof builtinRoutes> & Merged<Routes>
>;

export type HostApi = HostApiOf;

export class HostApiMismatch extends Error {
  constructor(
    readonly procedure: string,
    readonly cell: "input" | "output",
    message: string,
    readonly issues?: unknown,
  ) {
    super(message);
    this.name = "HostApiMismatch";
  }
}

type KindOf<P extends AnyProcedure> = P["_def"]["type"];

export type InputOf<P extends AnyProcedure> = inferProcedureInput<P>;

export type OutputOf<P extends AnyProcedure> = P extends AnySubscriptionProcedure
  ? inferSubscriptionOutput<P>
  : inferProcedureOutput<P>;

export type UnaryHand<P extends AnyProcedure> =
  undefined extends InputOf<P>
    ? (input?: InputOf<P>) => Promise<OutputOf<P>>
    : (input: InputOf<P>) => Promise<OutputOf<P>>;

export type StreamHand<P extends AnyProcedure> = (
  input: InputOf<P>,
  onFrame: (frame: OutputOf<P>) => void,
  onEnd?: (end?: HostStreamEnd) => void,
) => HostStream;

export type CallerOf<P extends AnyProcedure> =
  KindOf<P> extends "query"
    ? { readonly query: UnaryHand<P> }
    : KindOf<P> extends "mutation"
      ? { readonly mutate: UnaryHand<P> }
      : KindOf<P> extends "subscription"
        ? { readonly subscribe: StreamHand<P> }
        : never;

export type CallersOf<T extends HostRoutes> = { readonly [K in keyof T]: CallerOf<T[K]> };

const CELL = { input: "入参", output: "出参" } as const;

export function hostApiOf<Routes extends HostApiRoutes = readonly []>(
  connection: HostConnection,
  routes?: Routes,
): HostApiOf<Routes> {
  const api: Record<string, unknown> = {};
  for (const [name, procedure] of proceduresOf([...builtinRoutes, ...(routes ?? [])])) {
    const kind = procedure._def.type;
    api[name] =
      kind === "query"
        ? { query: (input: unknown) => unary(connection, name, procedure, "query", input) }
        : kind === "mutation"
          ? { mutate: (input: unknown) => unary(connection, name, procedure, "mutation", input) }
          : {
              subscribe: (
                input: unknown,
                onFrame: (frame: unknown) => void,
                onEnd?: (end?: HostStreamEnd) => void,
              ) => streaming(connection, name, procedure, input, onFrame, onEnd),
            };
  }
  return api as HostApiOf<Routes>;
}

function proceduresOf(routes: readonly HostRoutes[]): readonly (readonly [string, AnyProcedure])[] {
  return routes.flatMap((table) => Object.entries(table));
}

async function unary(
  connection: HostConnection,
  name: string,
  procedure: AnyProcedure,
  verb: "query" | "mutation",
  input: unknown,
): Promise<unknown> {
  const given = parseCell(name, "input", inputSchemaOf(procedure), input);
  const answer =
    verb === "query" ? await connection.query(name, given) : await connection.mutate(name, given);
  return parseCell(name, "output", outputSchemaOf(procedure), answer);
}

function streaming(
  connection: HostConnection,
  name: string,
  procedure: AnyProcedure,
  input: unknown,
  onFrame: (frame: unknown) => void,
  onEnd?: (end?: HostStreamEnd) => void,
): HostStream {
  const given = parseCell(name, "input", inputSchemaOf(procedure), input);
  const frames = framesOf(procedure);

  let arrived = 0;

  const stream = connection.subscribe(
    name,
    given,
    (frame) => {
      arrived += 1;
      const parsed = frames.safeParse(frame);
      if (!parsed.success) {
        stream.stop();
        throw frameMismatch(name, arrived, parsed.error);
      }
      onFrame(parsed.data);
    },
    (end) => onEnd?.(end),
  );
  return stream;
}

interface Checking {
  safeParse(
    value: unknown,
  ): { success: true; data: unknown } | { success: false; error: z.ZodError };
}

function wanted(value: unknown): Checking | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return typeof (value as { safeParse?: unknown }).safeParse === "function"
    ? (value as Checking)
    : undefined;
}

function inputSchemaOf(procedure: AnyProcedure): unknown {
  return (procedure._def.inputs as readonly unknown[])[0];
}

function outputSchemaOf(procedure: AnyProcedure): unknown {
  return (procedure._def as { readonly output?: unknown }).output;
}

// 订阅的帧 schema 在 .meta.frames 上：订阅没有 .output()。
function framesOf(procedure: AnyProcedure): Checking {
  const meta = (procedure._def as { readonly meta?: { readonly frames?: unknown } }).meta;
  const frames = wanted(meta?.frames);
  if (frames !== undefined) return frames;
  return {
    safeParse: (value: unknown) => ({ success: true, data: value }),
  };
}

function parseCell(
  name: string,
  cell: "input" | "output",
  schema: unknown,
  value: unknown,
): unknown {
  const checker = wanted(schema);
  if (checker === undefined) return value;
  const parsed = checker.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new HostApiMismatch(
    name,
    cell,
    `「${name}」的${CELL[cell]}未通过 schema 校验：${issuesOf(parsed.error)}`,
    parsed.error.issues,
  );
}

function frameMismatch(name: string, nth: number, error: z.ZodError): HostApiMismatch {
  return new HostApiMismatch(
    name,
    "output",
    `「${name}」第 ${nth} 片未通过 schema 校验：${issuesOf(error)}`,
    error.issues,
  );
}

function issuesOf(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length === 0 ? "整体" : issue.path.join(".")}：${issue.message}`)
    .join("；");
}
