import { WebSocket, type RawData } from "ws";

import {
  CLOSE_REPLACED,
  CLOSE_POLICY,
  CONTROL_HEARTBEAT_MS,
  CONTROL_PONG_WAIT_MS,
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
  attachMessageSchema,
  attachUrlOf,
  attachedMessageSchema,
  controlUrlOf,
  decodeFrame,
  helloMessageSchema,
  parseControlMessage,
} from "@ai-zen/agents-relay/protocol";

export interface RelayLinkOptions {
  readonly url: string;

  readonly hostId: string;

  readonly hostKey: string;

  readonly hostVersion: string;

  readonly accept: (socket: WebSocket) => void;

  readonly log: (line: string) => void;
}

export interface RelayLink {
  close(): Promise<void>;
}

const HANDSHAKE_TIMEOUT_MS = 5_000;

type State = "dialing" | "registered" | "down" | "stopped";

export async function startRelayLink(options: RelayLinkOptions): Promise<RelayLink> {
  const controlUrl = controlUrlOf(options.url);
  const attachUrl = attachUrlOf(options.url);
  const authorization = `Bearer ${options.hostKey}`;

  let state: State = "dialing";
  let closed = false;
  let attempt = 0;

  let control: WebSocket | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let pongTimer: NodeJS.Timeout | undefined;

  const dialingAttaches = new Set<WebSocket>();

  const transition = (next: State, line: string): void => {
    if (state === next) return;
    state = next;
    options.log(line);
  };

  const stopHeartbeat = (): void => {
    if (heartbeat !== undefined) clearInterval(heartbeat);
    if (pongTimer !== undefined) clearTimeout(pongTimer);
    heartbeat = undefined;
    pongTimer = undefined;
  };

  const dialAttach = (attachId: string): void => {
    if (closed) return;
    const socket = new WebSocket(attachUrl, {
      headers: { authorization },
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
    });
    dialingAttaches.add(socket);
    let handed = false;
    let failed: string | undefined;

    socket.on("unexpected-response", (request) => {
      failed = "unexpected response";
      request.destroy();
    });
    socket.on("error", (cause: Error) => {
      failed = cause.message;
    });
    socket.on("close", (code: number) => {
      dialingAttaches.delete(socket);
      if (handed) return;
      options.log(`relay: attach failed (${failed ?? `closed with ${String(code)}`})`);
    });
    socket.on("open", () => {
      dialingAttaches.delete(socket);
      if (closed) {
        socket.terminate();
        return;
      }
      socket.send(JSON.stringify(attachedMessageSchema.parse({ type: "attached", attachId })));
      handed = true;
      options.accept(socket);
    });
  };

  const schedule = (): void => {
    if (closed) return;
    const base = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    attempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      dialControl();
    }, delay);
    retryTimer.unref?.();
  };

  function dialControl(): void {
    if (closed) return;
    const socket = new WebSocket(controlUrl, {
      headers: { authorization },
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
    });
    control = socket;
    let status: number | undefined;
    let failure: string | undefined;
    let wasRegistered = false;

    socket.on("unexpected-response", (request, response) => {
      status = response.statusCode;
      request.destroy();
    });

    socket.on("error", (cause: Error) => {
      failure = cause.message;
    });

    socket.on("open", () => {
      socket.send(
        JSON.stringify(
          helloMessageSchema.parse({
            type: "hello",
            hostId: options.hostId,
            hostVersion: options.hostVersion,
          }),
        ),
      );
    });

    socket.on("pong", () => {
      if (pongTimer === undefined) return;
      clearTimeout(pongTimer);
      pongTimer = undefined;
    });

    socket.on("message", (data: RawData, isBinary: boolean) => {
      const message = isBinary ? undefined : parseControlMessage(decodeFrame(data));
      if (message === undefined) {
        socket.close(CLOSE_POLICY, "unexpected control message");
        return;
      }
      if (message.type === "registered") {
        wasRegistered = true;
        attempt = 0;
        stopHeartbeat();
        transition(
          "registered",
          message.replaced
            ? `relay: registered as ${message.hostId} (replaced the previous connection)`
            : `relay: registered as ${message.hostId}`,
        );
        heartbeat = setInterval(() => {
          if (socket.readyState !== WebSocket.OPEN) return;
          pongTimer = setTimeout(() => {
            socket.terminate();
          }, CONTROL_PONG_WAIT_MS);
          pongTimer.unref?.();
          socket.ping();
        }, CONTROL_HEARTBEAT_MS);
        heartbeat.unref?.();
        return;
      }
      if (message.type === "attach") {
        dialAttach(attachMessageSchema.parse(message).attachId);
      }
    });

    socket.on("close", (code: number) => {
      stopHeartbeat();
      if (control === socket) control = undefined;
      if (closed) return;
      if (code === CLOSE_REPLACED) {
        transition("stopped", "relay: another host registered the same relay id, stopped dialing");
        return;
      }
      if (status === 401) {
        transition(
          "stopped",
          `relay: the relay at ${controlUrl} rejected the key (401), stopped dialing`,
        );
        return;
      }
      const reason = status !== undefined ? String(status) : (failure ?? String(code));
      transition(
        "down",
        wasRegistered
          ? `relay: disconnected from ${controlUrl} (${reason}), retrying`
          : `relay: cannot reach ${controlUrl} (${reason}), retrying`,
      );
      schedule();
    });
  }

  dialControl();

  return {
    async close() {
      if (closed) return;
      closed = true;
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      stopHeartbeat();
      for (const socket of dialingAttaches) socket.terminate();
      dialingAttaches.clear();
      const socket = control;
      control = undefined;
      if (socket === undefined) return;
      await new Promise<void>((resolve) => {
        if (socket.readyState === WebSocket.CLOSED) return resolve();
        const done = (): void => resolve();
        socket.once("close", done);
        setTimeout(done, 500).unref?.();
        socket.close(1000);
      });
    },
  };
}
