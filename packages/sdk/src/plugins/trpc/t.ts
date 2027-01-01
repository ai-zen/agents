import { initTRPC } from "@trpc/server";
import type {
  AnyProcedure,
  TRPCDefaultErrorShape,
  TRPCError,
  TRPC_ERROR_CODE_KEY,
} from "@trpc/server";
import {
  TRPC_ERROR_CODES_BY_KEY,
  getStatusCodeFromKey,
} from "@trpc/server/unstable-core-do-not-import";
import type { z } from "zod";

import type { App } from "../../app/App.js";
import { HostError, internalError } from "../../app/errors.js";
import type { HostErrorCategory } from "../../app/errors.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

export interface HostApiContext {
  readonly app: App;

  readonly signal?: AbortSignal;
}

export interface ConnectionContext extends HostApiContext {
  readonly signal: AbortSignal;
  readonly token: string | null;
}

export type HostRoutes = Readonly<Record<string, AnyProcedure>>;

const TOKEN_REJECTED = "invalid host access token";

function foldFailure(shape: TRPCDefaultErrorShape, error: TRPCError, t: Translator): HostError {
  const cause = error.cause ?? error;
  if (cause instanceof HostError) return cause;

  if (error.code === "NOT_FOUND") {
    return new HostError(
      "procedure-missing",
      t("The router has no route by that name: {why}", { why: shape.message }),
    );
  }
  if (error.code === "BAD_REQUEST") {
    return new HostError(
      "input-invalid",
      t("The input of this call is not valid: {why}", { why: shape.message }),
    );
  }
  return internalError(cause);
}

const CODE_OF_CATEGORY: Readonly<Record<HostErrorCategory, TRPC_ERROR_CODE_KEY>> = {
  "invalid-params": "BAD_REQUEST",
  "not-found": "NOT_FOUND",
  unsupported: "METHOD_NOT_SUPPORTED",
  unauthorized: "UNAUTHORIZED",
  busy: "CONFLICT",
  internal: "INTERNAL_SERVER_ERROR",
};

export const hostTrpc = initTRPC.context<ConnectionContext>().create({
  errorFormatter: ({ shape, error, ctx }) => {
    const host = foldFailure(shape, error, ctx?.app?.translator?.t ?? passThrough);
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

const gate = hostTrpc.middleware(async ({ ctx, next }) => {
  const token = ctx.token;
  if (token === null || (await ctx.app.credentials.verify(token)) === undefined) {
    throw new HostError("unauthorized", ctx.app.translator.t(TOKEN_REJECTED));
  }
  return await next();
});

export const hostProcedure = hostTrpc.procedure.use(gate);

// 订阅的帧 schema 记在 .meta.frames：.output() 挂在整条 AsyncIterable 上验不过。
export function hostStream<Frames extends z.ZodType>(frames: Frames) {
  return hostProcedure.meta({ frames });
}
