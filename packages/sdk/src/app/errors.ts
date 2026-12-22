import { AgentError } from "@ai-zen/agents-core";

export const HOST_ERROR_CODES = {
  "acp-connection-taken": "invalid-params",
  "agent-exists": "invalid-params",
  "agent-id-immutable": "invalid-params",
  "agent-id-invalid": "invalid-params",
  "agent-id-mismatch": "invalid-params",
  "agent-model-missing": "invalid-params",
  "agent-permission-ambiguous": "invalid-params",
  "agent-permission-names": "invalid-params",
  "agent-system-message-missing": "invalid-params",
  "agent-thresholds-inverted": "invalid-params",
  "agent-thresholds-missing": "invalid-params",
  "asset-count-exceeded": "invalid-params",
  "asset-too-large": "invalid-params",
  "config-unreadable": "invalid-params",
  "cwd-not-directory": "invalid-params",
  "default-agent-missing": "invalid-params",
  "default-image-model-missing": "invalid-params",
  "default-model-missing": "invalid-params",
  "endpoint-exists": "invalid-params",
  "endpoint-factory-managed": "invalid-params",
  "endpoint-id-immutable": "invalid-params",
  "endpoint-id-missing": "invalid-params",
  "endpoint-in-use": "invalid-params",
  "form-answer-invalid": "invalid-params",
  "idempotency-key-mismatch": "invalid-params",
  "image-model-endpoint-missing": "invalid-params",
  "image-model-exists": "invalid-params",
  "image-model-factory-managed": "invalid-params",
  "image-model-id-immutable": "invalid-params",
  "image-model-id-missing": "invalid-params",
  "input-invalid": "invalid-params",
  "mcp-config-unreadable": "invalid-params",
  "model-endpoint-missing": "invalid-params",
  "model-exists": "invalid-params",
  "model-family-unsupported": "invalid-params",
  "model-id-immutable": "invalid-params",
  "model-id-missing": "invalid-params",
  "model-on-catalog-endpoint": "invalid-params",
  "model-reasoning-level-unknown": "invalid-params",
  "model-reset-endpoint-mismatch": "invalid-params",

  "plugin-in-use": "invalid-params",
  "plugin-not-toggleable": "invalid-params",
  "thinking-level-invalid": "invalid-params",
  "thinking-level-unavailable": "invalid-params",
  "version-invalid": "invalid-params",

  "acp-connection-missing": "not-found",

  "agent-missing": "not-found",
  "agent-not-in-catalog": "not-found",
  "asset-bytes-missing": "not-found",
  "asset-missing": "not-found",
  "endpoint-missing": "not-found",
  "form-missing": "not-found",
  "image-model-missing": "not-found",
  "image-model-not-in-catalog": "not-found",
  "mcp-server-missing": "not-found",
  "message-missing": "not-found",

  "model-missing": "not-found",
  "model-not-in-catalog": "not-found",

  "plugin-missing": "not-found",
  "procedure-missing": "not-found",
  "session-missing": "not-found",
  "version-not-available": "not-found",
  "workspace-cwd-missing": "not-found",
  "workspace-missing": "not-found",

  unauthorized: "unauthorized",

  "acp-missing": "unsupported",
  "assets-missing": "unsupported",
  "blobs-missing": "unsupported",
  "config-missing": "unsupported",
  "credentials-missing": "unsupported",
  "definitions-missing": "unsupported",
  "forms-missing": "unsupported",
  "guard-missing": "unsupported",
  "handoff-missing": "unsupported",
  "handoff-no-write-tool": "unsupported",
  "lifecycle-missing": "unsupported",
  "mcp-layer-not-writable": "unsupported",
  "mcp-missing": "unsupported",
  "models-missing": "unsupported",
  "notices-missing": "unsupported",
  "search-missing": "unsupported",
  "sessions-missing": "unsupported",
  "settings-missing": "unsupported",
  "store-missing": "unsupported",
  "tasks-missing": "unsupported",
  "trpc-missing": "unsupported",
  "upgrades-missing": "unsupported",
  "workspaces-missing": "unsupported",

  "session-busy": "busy",
  "handoff-busy": "busy",
  "handoff-in-progress": "busy",
  "handoff-output-paused": "busy",
  "input-paused": "busy",

  "model-not-completable": "internal",

  "plugin-uninstall-failed": "internal",

  internal: "internal",

  "request-failed": "internal",
  "stream-failed": "internal",
  closed: "internal",
  "asset-unsupported": "internal",
} as const satisfies Record<string, HostErrorCategory>;

export type HostErrorCode = keyof typeof HOST_ERROR_CODES;

export type HostErrorCategory =
  "invalid-params" | "not-found" | "unsupported" | "unauthorized" | "busy" | "internal";

export class HostError extends Error {
  readonly category: HostErrorCategory;

  constructor(
    readonly code: HostErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "HostError";
    this.category = HOST_ERROR_CODES[code];
  }
}

export function internalError(cause: unknown): HostError {
  const code = cause instanceof AgentError ? cause.code : "internal";
  const message = cause instanceof Error ? cause.message : String(cause);
  const error = new HostError(code, message);
  error.cause = cause;
  return error;
}
