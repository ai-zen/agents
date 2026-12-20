import { isTRPCClientError } from "@trpc/client";

import type { BoundaryCode, HostErrorCode } from "../link/errors.js";
import type { HostErrorCategory } from "../link/hostError.js";
import { HostFailure, HostGoneError } from "./failures.js";

const CONNECTION_LOST = "与宿主的连接断了，这一段此后收不到任何更新";

export class ClientError extends Error {

  readonly category: HostErrorCategory;

  readonly code: HostErrorCode | BoundaryCode | "connection_lost";

  readonly details?: unknown;

  readonly cause?: unknown;

  constructor(
    category: HostErrorCategory,
    code: HostErrorCode | BoundaryCode | "connection_lost",
    message: string,
    options: { details?: unknown; cause?: unknown } = {},
  ) {
    super(message);
    this.name = "ClientError";
    this.category = category;
    this.code = code;
    this.details = options.details;
    this.cause = options.cause;
  }
}

export const CONNECTION_LOST_CODE = "connection_lost";

const CONNECTION_LOST_CATEGORY: HostErrorCategory = "internal";

export function clientErrorOf(cause: unknown): ClientError {
  if (cause instanceof ClientError) return cause;

  if (cause instanceof HostGoneError) return lost(cause);

  if (cause instanceof HostFailure) {
    return fromFrame(cause.category, cause.hostCode, cause.message, cause.details, cause);
  }

  if (isTRPCClientError(cause)) {
    const data = (cause.data ?? {}) as Record<string, unknown>;
    return fromFrame(
      data["hostCategory"],
      data["hostCode"],
      cause.message,
      data["hostDetails"],
      cause,
    );
  }

  const message = cause instanceof Error ? cause.message : String(cause);
  return new ClientError("internal", "internal", message, { cause });
}

export function isClientError(cause: unknown): cause is ClientError {
  return cause instanceof ClientError;
}

function lost(cause: unknown): ClientError {
  return new ClientError(CONNECTION_LOST_CATEGORY, CONNECTION_LOST_CODE, CONNECTION_LOST, {
    cause,
  });
}

function fromFrame(
  category: unknown,
  code: unknown,
  message: string,
  details: unknown,
  cause: unknown,
): ClientError {
  if (typeof category !== "string" || typeof code !== "string") return lost(cause);
  return new ClientError(
    category as HostErrorCategory,
    code as HostErrorCode | BoundaryCode,
    message,
    {
      details,
      cause,
    },
  );
}
