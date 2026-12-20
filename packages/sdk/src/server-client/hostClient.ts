import { describe } from "../app/document.js";
import {
  createTRPCClient,
  createWSClient,
  getUntypedClient,
  isTRPCClientError,
  wsLink,
  type TRPCWebSocketClient,
} from "@trpc/client";
import type { AnyRouter } from "@trpc/server";
import WebSocket from "ws";

import type { HostTransport } from "./hostApi.js";
import { HostFailure, HostGoneError } from "./failures.js";

export { HostFailure, HostGoneError, isHostGone } from "./failures.js";

export type HostStreamEnd =
  { readonly kind: "lost"; readonly cause: unknown } | { readonly kind: "completed" };

export interface HostStream {
  readonly settled: Promise<void>;

  readonly ended: boolean;
  stop(): void;
}

export interface HostConnection {
  query(path: string, input: unknown): Promise<unknown>;
  mutate(path: string, input: unknown): Promise<unknown>;

  subscribe(
    path: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end: HostStreamEnd) => void,
  ): HostStream;

  onGone(listener: (cause: HostGoneError) => void): () => void;

  readonly gone: boolean;

  readonly lostAt: number | undefined;

  close(): Promise<void>;
}

export function hostTransportOf(connection: HostConnection): HostTransport {
  return {
    query: (name, input) => connection.query(name, input),
    mutate: (name, input) => connection.mutate(name, input),
    subscribe: async (name, input, onFrame, onEnd) => {
      const stream = connection.subscribe(name, input, onFrame, (end) => onEnd(end));
      return { settled: stream.settled, stop: () => stream.stop() };
    },
  };
}

const HOST_GONE_AFTER_MS = 5_000;

const KEEP_ALIVE_INTERVAL_MS = 5_000;
const KEEP_ALIVE_PONG_TIMEOUT_MS = 3_000;

function reconnectDelay(attemptIndex: number): number {
  return attemptIndex === 0 ? 0 : Math.min(250 * 2 ** (attemptIndex - 1), 1_000);
}

type TunedOptions = WebSocket.ClientOptions & { closeTimeout?: number };

class WatchingWebSocket extends WebSocket {
  constructor(url: string | URL) {
    const tuned: TunedOptions = { closeTimeout: 1_000, handshakeTimeout: 3_000 };
    super(url, [], tuned);
  }
}

interface LiveStream extends HostStream {
  end(outcome: HostStreamEnd | undefined): void;
}

type Waiting = (cause: Error | undefined) => void;

export interface HostClientOptions {
  readonly goneAfterMs?: number;

  readonly token: string;

  readonly now?: () => number;
}

export async function connectHost(
  url: string,
  options: HostClientOptions,
): Promise<HostConnection> {
  const goneAfterMs = options.goneAfterMs ?? HOST_GONE_AFTER_MS;

  const now = options.now ?? Date.now;
  const socket = createWSClient({
    url,

    connectionParams: { token: options.token },

    WebSocket: WatchingWebSocket as unknown as typeof globalThis.WebSocket,

    keepAlive: {
      enabled: true,
      intervalMs: KEEP_ALIVE_INTERVAL_MS,
      pongTimeoutMs: KEEP_ALIVE_PONG_TIMEOUT_MS,
    },
    retryDelayMs: reconnectDelay,
  });
  const host = getUntypedClient(
    createTRPCClient<AnyRouter>({ links: [wsLink({ client: socket })] }),
  );
  try {
    await connected(socket, url);
  } catch (cause) {
    await socket.close();
    throw cause;
  }

  const streams = new Set<LiveStream>();

  const waiting = new Set<Waiting>();

  const inflight = new AbortController();

  const goneOnlookers = new Set<(cause: HostGoneError) => void>();

  let lostAt: number | undefined;

  let gone: HostGoneError | undefined;
  let goneTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const unlinked = (): void => {
    if (lostAt !== undefined) return;
    lostAt = now();
    goneTimer = setTimeout(declareGone, goneAfterMs);

    goneTimer.unref?.();
  };

  const linked = (): void => {
    lostAt = undefined;
    gone = undefined;
    stopGoneTimer();
    for (const waiter of [...waiting]) {
      waiting.delete(waiter);
      waiter(undefined);
    }
  };

  const stopGoneTimer = (): void => {
    if (goneTimer === undefined) return;
    clearTimeout(goneTimer);
    goneTimer = undefined;
  };

  function declareGone(): void {
    goneTimer = undefined;
    const cause = new HostGoneError(url, goneAfterMs);
    gone = cause;
    for (const waiter of [...waiting]) {
      waiting.delete(waiter);
      waiter(cause);
    }
    for (const stream of [...streams]) stream.end({ kind: "lost", cause });
    for (const listener of [...goneOnlookers]) listener(cause);
  }

  const watch = socket.connectionState.subscribe({
    next(state) {
      if (state.state === "pending") linked();
      else unlinked();
    },
  });

  const closedError = (): Error =>
    new Error(`与宿主「${url}」的连接已关闭：本次调用无法发送，请重新创建一个客户端后重试`);

  function ready(): Promise<void> {
    if (closed) return Promise.reject(closedError());
    if (gone !== undefined) return Promise.reject(gone);
    if (lostAt === undefined) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      waiting.add((cause) => (cause === undefined ? resolve() : reject(cause)));
    });
  }

  return {
    query: async (path, input) => {
      await ready();

      return ask(() => host.query(path, input, { signal: inflight.signal }));
    },
    mutate: async (path, input) => {
      await ready();
      return ask(() => host.mutation(path, input, { signal: inflight.signal }));
    },

    subscribe(path, input, onFrame, onEnd): HostStream {
      let settle: () => void = () => {};
      const settled = new Promise<void>((resolve) => {
        settle = resolve;
      });

      let ended = false;

      let unsubscribe: (() => void) | undefined;

      let queued: Waiting | undefined;

      const end = (outcome: HostStreamEnd | undefined): void => {
        if (ended) return;
        ended = true;
        if (queued !== undefined) {
          waiting.delete(queued);
          queued = undefined;
        }
        const drop = unsubscribe;
        unsubscribe = undefined;
        streams.delete(stream);
        settle();
        if (outcome !== undefined) onEnd(outcome);
        drop?.();
      };

      const stream: LiveStream = {
        settled,
        get ended(): boolean {
          return ended;
        },
        stop(): void {
          if (ended) return;
          end(undefined);
        },
        end,
      };

      streams.add(stream);

      const open = (): void => {
        const subscription = host.subscription(path, input, {
          onStarted: () => settle(),

          onData: (frame) => {
            settle();
            onFrame(frame);
          },

          onError: (cause) => end({ kind: "lost", cause }),

          onComplete: () => end({ kind: "completed" }),
        });

        if (ended) {
          subscription.unsubscribe();
          return;
        }
        unsubscribe = () => subscription.unsubscribe();
      };

      if (closed || gone !== undefined) {
        const cause = closed ? closedError() : gone;
        queueMicrotask(() => end({ kind: "lost", cause }));
      } else if (lostAt === undefined) {
        open();
      } else {
        queued = (cause) => {
          queued = undefined;
          if (ended) return;
          if (cause !== undefined) {
            end({ kind: "lost", cause });
            return;
          }
          open();
        };
        waiting.add(queued);
      }
      return stream;
    },

    onGone(listener: (cause: HostGoneError) => void): () => void {
      goneOnlookers.add(listener);
      return () => {
        goneOnlookers.delete(listener);
      };
    },

    get gone(): boolean {
      return gone !== undefined;
    },

    get lostAt(): number | undefined {
      return lostAt;
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      stopGoneTimer();

      goneOnlookers.clear();

      const closing = closedError();
      for (const waiter of [...waiting]) {
        waiting.delete(waiter);
        waiter(closing);
      }
      watch.unsubscribe();
      for (const stream of [...streams]) stream.stop();

      inflight.abort();

      await socket.close();
    },
  };
}

async function ask(call: () => Promise<unknown>): Promise<unknown> {
  try {
    return await call();
  } catch (cause) {
    throw failureOf(cause);
  }
}

function failureOf(cause: unknown): unknown {
  if (!isTRPCClientError(cause)) return cause;
  const data = (cause.data ?? {}) as Record<string, unknown>;
  return new HostFailure(
    typeof data["hostCategory"] === "string" ? data["hostCategory"] : undefined,
    typeof data["hostCode"] === "string" ? data["hostCode"] : undefined,
    cause.message,
    data["hostDetails"],
  );
}

function connected(socket: TRPCWebSocketClient, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let watch: { unsubscribe(): void } | undefined;
    const settle = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      watch?.unsubscribe();
      outcome();
    };
    watch = socket.connectionState.subscribe({
      next(state) {
        if (state.state === "pending") settle(resolve);
        else if (state.state === "connecting" && state.error !== null) {
          settle(() =>
            reject(
              new Error(`无法连接宿主「${url}」：${describe(state.error)}`, { cause: state.error }),
            ),
          );
        }
      },
    });

    if (settled) watch.unsubscribe();
  });
}
