import { HostError, internalError } from "./hostError.js";

export type HostStreamEnd =
  { readonly kind: "lost"; readonly cause: unknown } | { readonly kind: "completed" };

export interface HostStream {

  readonly settled: Promise<void>;

  readonly ended: boolean;
  stop(): void;
}

export function streamOf(
  iterable: AsyncIterable<unknown>,
  onFrame: (frame: unknown) => void,
  onEnd: (end: HostStreamEnd) => void,
): HostStream {
  const iterator = iterable[Symbol.asyncIterator]();

  let ended = false;
  let settle: () => void = () => {};
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });

  const finish = (outcome: HostStreamEnd | undefined): void => {
    if (ended) return;
    ended = true;
    settle();
    if (outcome !== undefined) onEnd(outcome);
  };

  void (async () => {
    try {
      for (;;) {
        const step = await iterator.next();

        if (ended) return;
        if (step.done === true) {
          finish({ kind: "completed" });
          return;
        }
        onFrame(step.value);
        settle();
      }
    } catch (cause) {
      finish({ kind: "lost", cause: cause instanceof HostError ? cause : internalError(cause) });
    }
  })();

  return {
    settled,
    get ended(): boolean {
      return ended;
    },
    stop(): void {
      finish(undefined);
      const closing = iterator.return?.();
      if (closing !== undefined) void Promise.resolve(closing).catch(() => {});
    },
  };
}
