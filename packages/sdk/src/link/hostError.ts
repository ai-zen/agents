import { AgentError } from "@ai-zen/agents-core";

import type { BoundaryCode, HostErrorCode } from "./errors.js";

export type HostErrorCategory =
  "invalid-params" | "not-found" | "unsupported" | "cancelled" | "auth" | "busy" | "internal";

export class HostError extends Error {

  constructor(
    readonly category: HostErrorCategory,

    readonly code: HostErrorCode | BoundaryCode,

    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "HostError";
  }
}

export function internalError(cause: unknown): HostError {
  const code = cause instanceof AgentError ? cause.code : "internal";
  const message = cause instanceof Error ? cause.message : String(cause);
  const error = new HostError("internal", code, message);
  error.cause = cause;
  return error;
}
