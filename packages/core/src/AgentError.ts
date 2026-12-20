export type AgentErrorCode =

  | "request-failed"

  | "stream-failed"

  | "closed"

  | "input_paused"

  | "asset-unsupported";

export class AgentError extends Error {
  readonly code: AgentErrorCode;

  constructor(code: AgentErrorCode, message: string, options?: { cause?: unknown }) {

    super(message, options);
    this.name = "AgentError";
    this.code = code;
  }

  toJSON(): { code: AgentErrorCode; message: string } {
    return { code: this.code, message: this.message };
  }

  static fromJSON(value: { code: AgentErrorCode; message: string }): AgentError {
    return new AgentError(value.code, value.message);
  }
}
