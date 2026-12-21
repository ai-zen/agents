import { AgentError } from "@ai-zen/agents-core";

export type HostErrorCode =
  | "acp-connection-taken"
  | "agent-exists"
  | "agent-id-immutable"
  | "agent-id-invalid"
  | "agent-id-mismatch"
  | "agent-model-missing"
  | "agent-permission-ambiguous"
  | "agent-permission-names"
  | "agent-system-message-missing"
  | "agent-thresholds-inverted"
  | "agent-thresholds-missing"
  | "asset-count-exceeded"
  | "asset-too-large"
  | "config-unreadable"
  | "cwd-not-directory"
  | "default-agent-missing"
  | "default-image-model-missing"
  | "default-model-missing"
  | "endpoint-exists"
  | "endpoint-factory-managed"
  | "endpoint-id-immutable"
  | "endpoint-id-missing"
  | "endpoint-in-use"
  | "form-answer-invalid"
  | "idempotency-key-mismatch"
  | "image-model-endpoint-missing"
  | "image-model-exists"
  | "image-model-factory-managed"
  | "image-model-id-immutable"
  | "image-model-id-missing"
  | "mcp-config-unreadable"
  | "model-endpoint-missing"
  | "model-exists"
  | "model-family-unsupported"
  | "model-id-immutable"
  | "model-id-missing"
  | "model-on-catalog-endpoint"
  | "model-reasoning-level-unknown"
  | "model-reset-endpoint-mismatch"
  | "plugin-in-use"
  | "plugin-not-toggleable"
  | "thinking-level-invalid"
  | "thinking-level-unavailable"
  | "version-invalid"
  | "acp-connection-missing"
  | "agent-missing"
  | "agent-not-in-catalog"
  | "asset-bytes-missing"
  | "asset-missing"
  | "endpoint-missing"
  | "form-missing"
  | "image-model-missing"
  | "image-model-not-in-catalog"
  | "mcp-server-missing"
  | "message-missing"
  | "model-missing"
  | "model-not-in-catalog"
  | "plugin-missing"
  | "session-missing"
  | "version-not-available"
  | "workspace-cwd-missing"
  | "workspace-missing"
  | "unauthorized"
  | "acp-missing"
  | "handoff-no-write-tool"
  | "lifecycle-missing"
  | "mcp-layer-not-writable"
  | "busy"
  | "handoff-busy"
  | "handoff-in-progress"
  | "handoff-output-paused"
  | "input-paused"
  | "model-not-completable"
  | "plugin-uninstall-failed"
  | "internal"
  | "request-failed"
  | "stream-failed"
  | "closed"
  | "input_paused"
  | "asset-unsupported";

export type BoundaryCode = "procedure-missing" | "input-invalid";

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
