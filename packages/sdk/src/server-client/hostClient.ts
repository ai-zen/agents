import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";
import type { TRPCClient, TRPCWebSocketClient } from "@trpc/client";
import WebSocket from "ws";

import type { HostRouter } from "../plugins/trpc/router.js";
import { passThrough, type Translator } from "../app/translator/index.js";
import { describe } from "../app/document.js";

// 宿主是单线程 Node，2 核机器上跑多个会话/工具、大 JSON 与 SQLite 查询时事件循环停顿几秒很常见。
// 3 秒没回 PONG 就关连接会把好好的链路自己掐断，这里放宽到能容忍一阵忙碌，但仍能在断网/失联时察觉。
export const HOST_KEEP_ALIVE = {
  intervalMs: 15_000,
  pongTimeoutMs: 15_000,
} as const;

export interface HostKeepAlive {
  readonly intervalMs?: number;
  readonly pongTimeoutMs?: number;
}

// 重启宿主后刚监听的那一阵它可能还在收尾启动，3 秒握手超时会把一次正常重启打成连不上。
export const HOST_HANDSHAKE_TIMEOUT_MS = 15_000;

const RECONNECT_BASE_MS = 250;
const RECONNECT_MAX_MS = 1_000;
const CLOSE_TIMEOUT_MS = 1_000;

function reconnectDelay(attemptIndex: number): number {
  return attemptIndex === 0
    ? 0
    : Math.min(RECONNECT_BASE_MS * 2 ** (attemptIndex - 1), RECONNECT_MAX_MS);
}

type TunedOptions = WebSocket.ClientOptions & { closeTimeout?: number };

// closeTimeout 要短：`socket.close()` 得在 1 秒内返回，拔了网线也一样。
class WatchingWebSocket extends WebSocket {
  constructor(url: string | URL) {
    const tuned: TunedOptions = {
      closeTimeout: CLOSE_TIMEOUT_MS,
      handshakeTimeout: HOST_HANDSHAKE_TIMEOUT_MS,
    };
    super(url, [], tuned);
  }
}

export async function connectHost(
  url: string,
  options: { token: string; t?: Translator; keepAlive?: HostKeepAlive },
): Promise<{ client: TRPCClient<HostRouter>; socket: TRPCWebSocketClient }> {
  const t = options.t ?? passThrough;
  const socket = createWSClient({
    url,

    connectionParams: { token: options.token },

    WebSocket: WatchingWebSocket as unknown as typeof globalThis.WebSocket,

    keepAlive: {
      enabled: true,
      intervalMs: options.keepAlive?.intervalMs ?? HOST_KEEP_ALIVE.intervalMs,
      pongTimeoutMs: options.keepAlive?.pongTimeoutMs ?? HOST_KEEP_ALIVE.pongTimeoutMs,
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
              new Error(
                t('Cannot connect to the host "{url}": {why}', { url, why: describe(state.error) }),
                {
                  cause: state.error,
                },
              ),
            );
          }
        },
      });
    });
  } finally {
    watch?.unsubscribe();
  }
}
