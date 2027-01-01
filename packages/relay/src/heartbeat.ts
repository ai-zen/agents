import WebSocket from "ws";

import { CONTROL_HEARTBEAT_MS, CONTROL_PONG_WAIT_MS } from "./protocol.js";

export interface Heartbeat {
  start(): void;
  stop(): void;
}

export function heartbeatOf(
  ws: WebSocket,
  options: { readonly onTimeout?: () => void } = {},
): Heartbeat {
  let interval: NodeJS.Timeout | undefined;
  let pongTimer: NodeJS.Timeout | undefined;

  const stop = (): void => {
    if (interval !== undefined) clearInterval(interval);
    if (pongTimer !== undefined) clearTimeout(pongTimer);
    interval = undefined;
    pongTimer = undefined;
  };

  ws.on("pong", () => {
    if (pongTimer === undefined) return;
    clearTimeout(pongTimer);
    pongTimer = undefined;
  });

  return {
    start: () => {
      stop();
      interval = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        pongTimer = setTimeout(() => {
          options.onTimeout?.();
          ws.terminate();
        }, CONTROL_PONG_WAIT_MS);
        pongTimer.unref?.();
        ws.ping();
      }, CONTROL_HEARTBEAT_MS);
      interval.unref?.();
    },
    stop,
  };
}
