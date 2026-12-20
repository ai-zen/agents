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

export interface Subscribed {
  readonly settled: Promise<void>;
  stop(): void;
}

export interface HostTransport {
  query(name: string, input: unknown): Promise<unknown>;
  mutate(name: string, input: unknown): Promise<unknown>;

  subscribe(
    name: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end?: unknown) => void,
  ): Promise<Subscribed>;
}

export class HostApiMismatch extends Error {
  constructor(
    readonly procedure: string,
    readonly cell: "input" | "output" | "verb",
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

export interface MisusedVerb {
  (...args: never[]): never;
}

export type UnaryHand<P extends AnyProcedure> =
  undefined extends InputOf<P>
    ? (input?: InputOf<P>) => Promise<OutputOf<P>>
    : (input: InputOf<P>) => Promise<OutputOf<P>>;

export type StreamHand<P extends AnyProcedure> = (
  input: InputOf<P>,
  onFrame: (frame: OutputOf<P>) => void,
  onEnd?: (end?: unknown) => void,
) => Promise<Subscribed>;

export type CallerOf<P extends AnyProcedure> = {
  readonly kind: KindOf<P>;
  readonly query: KindOf<P> extends "query" ? UnaryHand<P> : MisusedVerb;
  readonly mutate: KindOf<P> extends "mutation" ? UnaryHand<P> : MisusedVerb;
  readonly subscribe: KindOf<P> extends "subscription" ? StreamHand<P> : MisusedVerb;
};

export type CallersOf<T extends HostRoutes> = { readonly [K in keyof T]: CallerOf<T[K]> };

const SAID: Record<KindOf<AnyProcedure>, string> = {
  query: "查询",
  mutation: "改动",
  subscription: "订阅",
};

const VERB: Record<KindOf<AnyProcedure>, string> = {
  query: "query",
  mutation: "mutate",
  subscription: "subscribe",
};

const CELL = { input: "入参", output: "出参" } as const;

export function hostApiOf<Routes extends HostApiRoutes = readonly []>(
  transport: HostTransport,
  routes?: Routes,
): HostApiOf<Routes> {
  const api: Record<string, CallerOf<AnyProcedure>> = {};
  for (const [name, procedure] of proceduresOf([...builtinRoutes, ...(routes ?? [])])) {
    api[name] = {
      kind: procedure._def.type,
      query: (input: unknown) => unary(transport, name, procedure, "query", input),
      mutate: (input: unknown) => unary(transport, name, procedure, "mutation", input),
      subscribe: (
        input: unknown,
        onFrame: (frame: unknown) => void,
        onEnd?: (end?: unknown) => void,
      ) => streaming(transport, name, procedure, input, onFrame, onEnd),
    } as unknown as CallerOf<AnyProcedure>;
  }
  return api as unknown as HostApiOf<Routes>;
}

function proceduresOf(routes: readonly HostRoutes[]): readonly (readonly [string, AnyProcedure])[] {
  return routes.flatMap((table) => Object.entries(table));
}

async function unary(
  transport: HostTransport,
  name: string,
  procedure: AnyProcedure,
  verb: "query" | "mutation",
  input: unknown,
): Promise<unknown> {
  onlyVerb(name, procedure, verb);
  const given = parseCell(name, "input", inputSchemaOf(procedure), input);
  const answer =
    verb === "query" ? await transport.query(name, given) : await transport.mutate(name, given);
  return parseCell(name, "output", outputSchemaOf(procedure), answer);
}

async function streaming(
  transport: HostTransport,
  name: string,
  procedure: AnyProcedure,
  input: unknown,
  onFrame: (frame: unknown) => void,
  onEnd?: (end?: unknown) => void,
): Promise<Subscribed> {
  onlyVerb(name, procedure, "subscription");
  const given = parseCell(name, "input", inputSchemaOf(procedure), input);
  const frames = framesOf(procedure);

  // 第一片可能比 subscribe 的答复先到，那一刻手里还没有能停的把手。
  let handle: Subscribed | undefined;

  let dropped = false;

  let arrived = 0;

  const stream = await transport.subscribe(
    name,
    given,
    (frame) => {
      if (dropped) return;
      arrived += 1;
      const parsed = frames.safeParse(frame);
      if (!parsed.success) {
        dropped = true;

        handle?.stop();
        throw frameMismatch(name, arrived, parsed.error);
      }
      onFrame(parsed.data);
    },
    (end) => onEnd?.(end),
  );
  handle = stream;

  if (dropped) stream.stop();

  return {
    settled: stream.settled,

    stop: () => {
      dropped = true;
      stream.stop();
    },
  };
}

function onlyVerb(name: string, procedure: AnyProcedure, verb: KindOf<AnyProcedure>): void {
  const kind = procedure._def.type;
  if (kind === verb) return;
  throw new HostApiMismatch(
    name,
    "verb",
    `「${name}」是${SAID[kind]}接口，不是${SAID[verb]}接口：该条目需使用 \`${VERB[kind]}\` 调用，使用 \`${VERB[verb]}\` 调用会被对端以「该路径没有此方法」拒绝`,
  );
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
