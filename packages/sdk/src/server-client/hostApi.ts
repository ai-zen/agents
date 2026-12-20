import type { z } from "zod";

import { builtinProcedures, type BuiltinProcedures } from "../link/tables.js";
import { mergeProcedures } from "../link/Procedures.js";
import type {
  CallerOf,
  CallersOf,
  Procedure,
  ProcedureTable,
  Subscribed,
} from "../link/Procedures.js";

export type HostApiRoutes = readonly ProcedureTable[];

type Intersect<T extends readonly ProcedureTable[]> = T extends readonly [
  infer Head extends ProcedureTable,
  ...infer Rest extends readonly ProcedureTable[],
]
  ? Head & Intersect<Rest>
  : unknown;

export type HostApiOf<Routes extends HostApiRoutes = readonly []> = CallersOf<
  BuiltinProcedures & Intersect<Routes>
>;

export type HostApi = HostApiOf;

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

const SAID: Record<Procedure["kind"], string> = {
  query: "查询",
  mutation: "改动",
  subscription: "订阅",
};

const VERB: Record<Procedure["kind"], string> = {
  query: "query",
  mutation: "mutate",
  subscription: "subscribe",
};

const CELL = { input: "入参", output: "出参" } as const;

export function hostApiOf<Routes extends HostApiRoutes = readonly []>(
  transport: HostTransport,
  routes?: Routes,
): HostApiOf<Routes> {
  const api: Record<string, CallerOf<Procedure>> = {};
  for (const [name, spec] of Object.entries(mergeProcedures([...builtinProcedures, ...(routes ?? [])]))) {
    api[name] = {
      kind: spec.kind,
      query: (input: unknown) => unary(transport, name, spec, "query", input),
      mutate: (input: unknown) => unary(transport, name, spec, "mutation", input),
      subscribe: (
        input: unknown,
        onFrame: (frame: unknown) => void,
        onEnd?: (end?: unknown) => void,
      ) => streaming(transport, name, spec, input, onFrame, onEnd),
    } as unknown as CallerOf<Procedure>;
  }
  return api as unknown as HostApiOf<Routes>;
}

async function unary(
  transport: HostTransport,
  name: string,
  spec: Procedure,
  verb: "query" | "mutation",
  input: unknown,
): Promise<unknown> {
  onlyVerb(name, spec, verb);
  const given = parseCell(name, "input", spec.input, input);
  const answer =
    verb === "query" ? await transport.query(name, given) : await transport.mutate(name, given);
  return parseCell(name, "output", spec.output, answer);
}

async function streaming(
  transport: HostTransport,
  name: string,
  spec: Procedure,
  input: unknown,
  onFrame: (frame: unknown) => void,
  onEnd?: (end?: unknown) => void,
): Promise<Subscribed> {
  onlyVerb(name, spec, "subscription");
  const given = parseCell(name, "input", spec.input, input);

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
      const parsed = spec.output.safeParse(frame);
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

function onlyVerb(name: string, spec: Procedure, verb: Procedure["kind"]): void {
  if (spec.kind === verb) return;
  throw new HostApiMismatch(
    name,
    "verb",
    `「${name}」是一条${SAID[spec.kind]}，不是${SAID[verb]}：这一条要用 \`${VERB[spec.kind]}\` 叫，拿 \`${VERB[verb]}\` 叫只会被对端按「这条路没有这个动词」拒掉`,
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
