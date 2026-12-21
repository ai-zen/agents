import { describe } from "../app/document.js";
import { createTRPCClient, createWSClient, getUntypedClient, wsLink } from "@trpc/client";
import type { AnyRouter } from "@trpc/server";
import WebSocket from "ws";

import { clientErrorOf, connectionLost, type ClientError } from "./errors.js";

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
    onEnd: (end?: HostStreamEnd) => void,
  ): HostStream;

  readonly gone: boolean;

  close(): Promise<void>;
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

type Waiting = (cause: ClientError | undefined) => void;

type LinkState = "up" | "down" | "gone" | "closed";

export interface HostClientOptions {
  readonly goneAfterMs?: number;

  readonly token: string;
}

export async function connectHost(
  url: string,
  options: HostClientOptions,
): Promise<HostConnection> {
  const goneAfterMs = options.goneAfterMs ?? HOST_GONE_AFTER_MS;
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

  const streams = new Set<LiveStream>();

  const waiting = new Set<Waiting>();

  const inflight = new AbortController();

  let state: LinkState = "down";
  let goneTimer: ReturnType<typeof setTimeout> | undefined;
  let dialled: ((cause?: unknown) => void) | undefined;

  const dial = new Promise<void>((resolve, reject) => {
    dialled = (cause) => (cause === undefined ? resolve() : reject(cause));
  });

  const goneError = (): ClientError =>
    connectionLost(new Error(`无法连接宿主「${url}」：连接断开后 ${goneAfterMs}ms 内未能重新连接`));

  const stopGoneTimer = (): void => {
    if (goneTimer === undefined) return;
    clearTimeout(goneTimer);
    goneTimer = undefined;
  };

  const wakeWaiters = (cause: ClientError | undefined): void => {
    for (const waiter of [...waiting]) {
      waiting.delete(waiter);
      waiter(cause);
    }
  };

  function declareGone(): void {
    goneTimer = undefined;
    state = "gone";
    const cause = goneError();
    wakeWaiters(cause);
    for (const stream of [...streams]) stream.end({ kind: "lost", cause });
  }

  let watch: { unsubscribe(): void } | undefined;
  watch = socket.connectionState.subscribe({
    next(next) {
      if (next.state === "pending") {
        state = "up";
        stopGoneTimer();
        const up = dialled;
        dialled = undefined;
        up?.();
        wakeWaiters(undefined);
        return;
      }
      if (next.state === "connecting" && next.error !== null && dialled !== undefined) {
        const refuse = dialled;
        dialled = undefined;
        watch?.unsubscribe();
        refuse(new Error(`无法连接宿主「${url}」：${describe(next.error)}`, { cause: next.error }));
        return;
      }
      if (state !== "up") return;
      state = "down";
      goneTimer = setTimeout(declareGone, goneAfterMs);
      goneTimer.unref?.();
    },
  });
  try {
    await dial;
  } catch (cause) {
    await socket.close();
    throw clientErrorOf(cause);
  }

  function ready(): Promise<void> {
    if (state === "closed") return Promise.reject(connectionLost());
    if (state === "gone") return Promise.reject(goneError());
    if (state === "up") return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      waiting.add((cause) => (cause === undefined ? resolve() : reject(cause)));
    });
  }

  const ask = async (call: () => Promise<unknown>): Promise<unknown> => {
    try {
      return await call();
    } catch (cause) {
      throw state === "closed" ? connectionLost(cause) : clientErrorOf(cause);
    }
  };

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

      const end = (outcome: HostStreamEnd | undefined): void => {
        if (ended) return;
        ended = true;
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
        stop: () => end(undefined),
        end,
      };

      streams.add(stream);

      void (async () => {
        try {
          await ready();
        } catch (cause) {
          end({ kind: "lost", cause });
          return;
        }
        if (ended) return;
        const subscription = host.subscription(path, input, {
          onStarted: () => settle(),

          onData: (frame) => {
            if (ended) return;
            settle();
            onFrame(frame);
          },

          onError: (cause) => end({ kind: "lost", cause: clientErrorOf(cause) }),

          onComplete: () => end({ kind: "completed" }),
        });
        if (ended) {
          subscription.unsubscribe();
          return;
        }
        unsubscribe = () => subscription.unsubscribe();
      })();

      return stream;
    },

    get gone(): boolean {
      return state === "gone";
    },

    async close(): Promise<void> {
      if (state === "closed") return;
      state = "closed";
      stopGoneTimer();

      wakeWaiters(connectionLost());
      for (const stream of [...streams]) stream.stop();

      inflight.abort();

      await socket.close();
    },
  };
}
