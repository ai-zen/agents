import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";
import type { TRPCClient, TRPCWebSocketClient } from "@trpc/client";
import WebSocket from "ws";

import type { HostRouter } from "../plugins/trpc/router.js";
import { passThrough, type Translator } from "../app/translator/index.js";

const KEEP_ALIVE_INTERVAL_MS = 5_000;
const KEEP_ALIVE_PONG_TIMEOUT_MS = 3_000;

function reconnectDelay(attemptIndex: number): number {
  return attemptIndex === 0 ? 0 : Math.min(250 * 2 ** (attemptIndex - 1), 1_000);
}

type TunedOptions = WebSocket.ClientOptions & { closeTimeout?: number };

// closeTimeout 要短：`socket.close()` 得在 1 秒内返回，拔了网线也一样。
class WatchingWebSocket extends WebSocket {
  constructor(url: string | URL) {
    const tuned: TunedOptions = { closeTimeout: 1_000, handshakeTimeout: 3_000 };
    super(url, [], tuned);
  }
}

export async function connectHost(
  url: string,
  options: { token: string; t?: Translator },
): Promise<{ client: TRPCClient<HostRouter>; socket: TRPCWebSocketClient }> {
  const t = options.t ?? passThrough;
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

  try {
    await firstConnection(socket, url, t);
  } catch (cause) {
    await socket.close();
    throw cause;
  }

  return { client: createTRPCClient<HostRouter>({ links: [wsLink({ client: socket })] }), socket };
}

// 连不上要当场说：不等 tRPC 自己一回回重试，先给调用方一句带地址的实话。
async function firstConnection(
  socket: TRPCWebSocketClient,
  url: string,
  t: Translator,
): Promise<void> {
  let watch: { unsubscribe(): void } | undefined;
  let settled = false;
  try {
    await new Promise<void>((resolve, reject) => {
      watch = socket.connectionState.subscribe({
        next: (state) => {
          if (settled) return;
          if (state.state === "pending") {
            settled = true;
            resolve();
            return;
          }
          if (state.state === "connecting" && state.error !== null) {
            settled = true;
            reject(
              new Error(t("无法连接宿主「{url}」：{why}", { url, why: describe(state.error) }), {
                cause: state.error,
              }),
            );
          }
        },
      });
    });
  } finally {
    watch?.unsubscribe();
  }
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
