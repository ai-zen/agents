import type { z } from "zod";

import { controllersByName, type Controller, type ControllerEntry } from "../app/controller.js";
import { builtinControllers } from "../server/builtinControllers.js";

export type HostApiRoutes = readonly Controller[];

type MergedControllers<T extends readonly Controller[]> = T extends readonly [
  infer Head extends Controller,
  ...infer Rest extends readonly Controller[],
]
  ? Head & MergedControllers<Rest>
  : unknown;

export type HostApiOf<Routes extends HostApiRoutes = readonly []> = CallersOf<
  MergedControllers<typeof builtinControllers> & MergedControllers<Routes>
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

export type InputOf<E extends ControllerEntry> = z.infer<E["input"]>;
export type OutputOf<E extends ControllerEntry> = z.infer<E["output"]>;

export interface MisusedVerb {
  (...args: never[]): never;
}

export type UnaryHand<E extends ControllerEntry> =
  undefined extends InputOf<E>
    ? (input?: InputOf<E>) => Promise<OutputOf<E>>
    : (input: InputOf<E>) => Promise<OutputOf<E>>;

export type StreamHand<E extends ControllerEntry> = (
  input: InputOf<E>,
  onFrame: (frame: OutputOf<E>) => void,
  onEnd?: (end?: unknown) => void,
) => Promise<Subscribed>;

export type CallerOf<E extends ControllerEntry> = {
  readonly kind: E["kind"];
  readonly query: E["kind"] extends "query" ? UnaryHand<E> : MisusedVerb;
  readonly mutate: E["kind"] extends "mutation" ? UnaryHand<E> : MisusedVerb;
  readonly subscribe: E["kind"] extends "subscription" ? StreamHand<E> : MisusedVerb;
};

export type CallersOf<T extends Controller> = { readonly [K in keyof T]: CallerOf<T[K]> };

const SAID: Record<ControllerEntry["kind"], string> = {
  query: "查询",
  mutation: "改动",
  subscription: "订阅",
};

const VERB: Record<ControllerEntry["kind"], string> = {
  query: "query",
  mutation: "mutate",
  subscription: "subscribe",
};

const CELL = { input: "入参", output: "出参" } as const;

export function hostApiOf<Routes extends HostApiRoutes = readonly []>(
  transport: HostTransport,
  routes?: Routes,
): HostApiOf<Routes> {
  const api: Record<string, CallerOf<ControllerEntry>> = {};
  for (const [name, entry] of controllersByName([...builtinControllers, ...(routes ?? [])])) {
    api[name] = {
      kind: entry.kind,
      query: (input: unknown) => unary(transport, name, entry, "query", input),
      mutate: (input: unknown) => unary(transport, name, entry, "mutation", input),
      subscribe: (
        input: unknown,
        onFrame: (frame: unknown) => void,
        onEnd?: (end?: unknown) => void,
      ) => streaming(transport, name, entry, input, onFrame, onEnd),
    } as unknown as CallerOf<ControllerEntry>;
  }
  return api as unknown as HostApiOf<Routes>;
}

async function unary(
  transport: HostTransport,
  name: string,
  entry: ControllerEntry,
  verb: "query" | "mutation",
  input: unknown,
): Promise<unknown> {
  onlyVerb(name, entry, verb);
  const given = parseCell(name, "input", entry.input, input);
  const answer =
    verb === "query" ? await transport.query(name, given) : await transport.mutate(name, given);
  return parseCell(name, "output", entry.output, answer);
}

async function streaming(
  transport: HostTransport,
  name: string,
  entry: ControllerEntry,
  input: unknown,
  onFrame: (frame: unknown) => void,
  onEnd?: (end?: unknown) => void,
): Promise<Subscribed> {
  onlyVerb(name, entry, "subscription");
  const given = parseCell(name, "input", entry.input, input);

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
      const parsed = entry.output.safeParse(frame);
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

function onlyVerb(name: string, entry: ControllerEntry, verb: ControllerEntry["kind"]): void {
  if (entry.kind === verb) return;
  throw new HostApiMismatch(
    name,
    "verb",
    `「${name}」是一条${SAID[entry.kind]}，不是${SAID[verb]}：这个条目要用 \`${VERB[entry.kind]}\` 叫，拿 \`${VERB[verb]}\` 叫只会被对端按「这条路没有这个动词」拒掉`,
  );
}

function parseCell(
  name: string,
  cell: "input" | "output",
  schema: z.ZodType,
  value: unknown,
): unknown {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new HostApiMismatch(
    name,
    cell,
    `「${name}」的${CELL[cell]}过不了表上那一份校验：${issuesOf(parsed.error)}`,
    parsed.error.issues,
  );
}

function frameMismatch(name: string, nth: number, error: z.ZodError): HostApiMismatch {
  return new HostApiMismatch(
    name,
    "output",
    `「${name}」第 ${nth} 片过不了表上那一份校验：${issuesOf(error)}`,
    error.issues,
  );
}

function issuesOf(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length === 0 ? "整体" : issue.path.join(".")}：${issue.message}`)
    .join("；");
}
