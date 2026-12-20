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
    super(`连不上宿主「${url}」：这条连接断开之后 ${waitedMs}ms 之内没有再接上`);
    this.name = "HostGoneError";
  }
}

export function isHostGone(cause: unknown): cause is HostGoneError {
  return cause instanceof HostGoneError;
}
