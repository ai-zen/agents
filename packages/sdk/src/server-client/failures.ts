export class HostFailure extends Error {
  constructor(
    readonly category: string | undefined,
    readonly hostCode: string | undefined,
    message: string,
    readonly details: unknown,
  ) {
    super(message);
    this.name = "HostFailure";
  }
}

export class HostGoneError extends Error {
  constructor(
    readonly url: string,
    readonly waitedMs: number,
  ) {
    super(`无法连接宿主「${url}」：连接断开后 ${waitedMs}ms 内未能重新连接`);
    this.name = "HostGoneError";
  }
}

export function isHostGone(cause: unknown): cause is HostGoneError {
  return cause instanceof HostGoneError;
}
