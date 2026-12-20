import { initTRPC } from "@trpc/server";
import type {
  AnyProcedure,
  AnyRouter,
  TRPCDefaultErrorShape,
  TRPCError,
  TRPC_ERROR_CODE_KEY,
} from "@trpc/server";
import {
  TRPC_ERROR_CODES_BY_KEY,
  getStatusCodeFromKey,
} from "@trpc/server/unstable-core-do-not-import";
import type { WebSocket } from "ws";

import type { CallContext, Controller } from "../app/controller.js";
import { controllersByName } from "../app/controller.js";
import type { App } from "../app/App.js";
import { builtinControllers } from "./builtinControllers.js";
import { HostError, internalError } from "../app/errors.js";
import type { HostErrorCategory } from "../app/errors.js";
import { writeHostFile } from "./HostFile.js";

export type HostApiContext = CallContext;

export interface ConnectionContext extends HostApiContext {
  readonly token: string | null;
}

const TOKEN_REJECTED = "宿主访问令牌无效";

function foldFailure(shape: TRPCDefaultErrorShape, error: TRPCError): HostError {
  const cause = error.cause ?? error;
  if (cause instanceof HostError) return cause;

  if (error.code === "NOT_FOUND") {
    return new HostError(
      "not-found",
      "procedure-missing",
      `控制器里没有这个名字：${shape.message}`,
    );
  }
  if (error.code === "BAD_REQUEST") {
    return new HostError(
      "invalid-params",
      "input-invalid",
      `这一次调用的入参不成立：${shape.message}`,
    );
  }
  return internalError(cause);
}

const CODE_OF_CATEGORY: Readonly<Record<HostErrorCategory, TRPC_ERROR_CODE_KEY>> = {
  "invalid-params": "BAD_REQUEST",
  "not-found": "NOT_FOUND",
  unsupported: "METHOD_NOT_SUPPORTED",
  cancelled: "CLIENT_CLOSED_REQUEST",
  auth: "UNAUTHORIZED",
  busy: "CONFLICT",
  internal: "INTERNAL_SERVER_ERROR",
};

export interface HostApiRouterOptions {
  readonly controllers?: readonly Controller[];
  readonly routes?: readonly Controller[];
}

export function createHostApiRouter(options: HostApiRouterOptions = {}): AnyRouter {
  const entries = controllersByName([
    ...(options.controllers ?? builtinControllers),
    ...(options.routes ?? []),
  ]);

  const t = initTRPC.context<ConnectionContext>().create({
    errorFormatter: ({ shape, error }) => {
      const host = foldFailure(shape, error);
      // code、data.code、data.httpStatus 是同一件事的三处，少改一处就会互相打架。
      const code = CODE_OF_CATEGORY[host.category];
      const onWire = TRPC_ERROR_CODES_BY_KEY[code];
      return {
        ...shape,
        code: onWire,
        message: host.message,
        data: {
          ...shape.data,
          code,
          httpStatus: getStatusCodeFromKey(code),
          hostCode: host.code,
          hostCategory: host.category,
          ...(host.details === undefined ? {} : { hostDetails: host.details }),
        },
      };
    },
  });

  const gate = t.middleware(({ ctx, next }) => {
    const token = ctx.token;
    if (token === null || ctx.app.credentials.verify(token) === undefined) {
      throw new HostError("auth", "unauthorized", TOKEN_REJECTED);
    }
    return next();
  });
  const record: Record<string, AnyProcedure> = {};

  for (const [name, entry] of entries) {
    const run = ({ input, ctx }: { input: unknown; ctx: HostApiContext }) =>
      entry.call(input as never, ctx);

    const validated = t.procedure.use(gate).input(entry.input);

    if (entry.kind === "subscription") {
      const output = entry.output;

      // 订阅出参逐片校验：.output() 挂在整条 AsyncIterable 上必然失败。
      record[name] = validated.subscription(async function* ({
        input,
        ctx,
      }: {
        input: unknown;
        ctx: HostApiContext;
      }) {
        const stream = await entry.call(input as never, ctx);
        for await (const item of stream as AsyncIterable<unknown>) yield output.parse(item);
      });
      continue;
    }

    const built = validated.output(entry.output);

    record[name] = entry.kind === "query" ? built.query(run) : built.mutation(run);
  }

  return t.router(record);
}

export type HostApiRouter = ReturnType<typeof createHostApiRouter>;

export interface ListenOptions {
  readonly app: App;

  readonly host: string;

  readonly port: number;
  readonly controllers?: readonly Controller[];

  readonly discoveryFile: string;

  readonly version: string;
  readonly dataRoot: string;
}

export interface Listening {
  readonly url: string;
  readonly port: number;

  readonly router: HostApiRouter;

  close(): Promise<void>;

  accept(socket: WebSocket): void;
}

export async function listen(options: ListenOptions): Promise<Listening> {
  const { app, host, port } = options;

  const router = createHostApiRouter({
    controllers: options.controllers,
    routes: app.controllers.list(),
  });

  const serve = app.serve;
  if (serve === undefined) {
    throw new Error(
      "起不了服务：这个根上没有 serve 那个字段（`AppDeps.serve`）。装配方交 ws 那一份实现（`wsServe()`），或者自己写一份",
    );
  }
  const serving = await serve.listen({
    host,
    port,
    router,
    contextOf: ({ signal, connectionParams }): ConnectionContext => ({
      app,
      signal,
      token: tokenOf(connectionParams),
    }),
  });
  const actualPort = serving.port;

  const url = `ws://${host}:${actualPort}`;

  try {
    writeHostFile(options.discoveryFile, {
      pid: process.pid,
      url,
      version: options.version,
      dataRoot: options.dataRoot,
      startedAt: new Date().toISOString(),
    });
  } catch (cause) {
    await serving.close();
    throw cause;
  }

  app.log.warn(`listening on ${url}`);

  return {
    url,
    port: actualPort,
    router,
    close: serving.close,
    accept: serving.accept,
  };
}

function tokenOf(params: Readonly<Record<string, string | undefined>> | null): string | null {
  const token = params?.["token"];
  return typeof token === "string" ? token : null;
}
