/**
 * 宿主那一侧的拨号线：让宿主**主动**连到中转上（控制连接 `/c`），并在中转说「有客户端在等」时回拨一条
 * 数据连接（`/a`），把它交给本机那台路由服务（`Listening.accept`）。
 *
 * 这一层只管与中转的那条链路（控制连接、心跳、退避重连、回拨、顶号那一码就不再拨）；tRPC 的协议、
 * 令牌、令牌闸一格都不在这里 —— 回拨回来的 socket 是交给 `@ai-zen/agents-sdk` 的 `server/ws.ts` 那扇门的，与本地监听同一个门。
 *
 * 三件在这一层被判的事：
 * 1. **重连**：控制连接断了就退避着再拨（`min(250·2^n, 5 000)` 乘 0.8~1.2 的抖动）。宿主不能因为中转
 *    不在就起不来、也不能因为中转重启就永远不再连 —— 本机直连那一条不依赖这一层；
 * 2. **不再拨**：`4001`（同 id 的另一台宿登记了，顶号）与升级阶段 `401`（密钥不对）是**终态** ——
 *    再拨只是把对方那一台再顶回来，两台同 id 会永远乒乓；
 * 3. **半开**：登记之后每 5 s 一条 ws `ping`，3 s 内不回 `pong` 就当对面没了（`terminate` → 走重连）。
 *    数与中转那一侧同源（`@ai-zen/agents-relay/protocol`），两侧各自判。
 *
 * 心跳与退避的定时器全部 `unref`：这一层不替宿主的进程把事件循环撑住。
 */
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
  /** 中转的基地址（已去尾斜杠、已判过 wss/回环那一格）：`wss://relay.example.com` 那样 */
  readonly url: string;
  /** 登记用的路由键（`--relay-id` 给的、或者 `<数据根>/v2/run/relay-id` 里那一份） */
  readonly hostId: string;
  /** 预共享密钥（`--relay-key` 给的、或者 `<数据根>/v2/run/relay.key` 里那一份） */
  readonly hostKey: string;
  /** 这台是哪一版（进 `hello`，只入中转那一行日志） */
  readonly hostVersion: string;
  /**
   * 回拨拿到的那条 socket 交给谁：`Listening.accept`（`@ai-zen/agents-sdk` 的 `server/ws.ts` 那扇门）。
   * 这一层不碰 tRPC，只把 socket 递过去。
   */
  readonly accept: (socket: WebSocket) => void;
  /** 一行一条的去处（只在状态迁移时写：登记、断开、不再拨号） */
  readonly log: (line: string) => void;
}

export interface RelayLink {
  /** 收工：不再拨、把在拨的那几条掐掉。`close()` 之后还在手上的回拨 socket 由路由服务那一侧收 */
  close(): Promise<void>;
}

/** 拨号超时（握手）：对面不回话就当这一趟没了（走重连），不挂在那儿等系统自己的几十秒 */
const HANDSHAKE_TIMEOUT_MS = 5_000;

type State = "dialing" | "registered" | "down" | "stopped";

export async function startRelayLink(options: RelayLinkOptions): Promise<RelayLink> {
  const controlUrl = controlUrlOf(options.url);
  const attachUrl = attachUrlOf(options.url);
  const authorization = `Bearer ${options.hostKey}`;

  /** 这一层的状态（只为了「日志只在迁移时写」这一格，与拨号无关） */
  let state: State = "dialing";
  let closed = false;
  let attempt = 0;

  let control: WebSocket | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let pongTimer: NodeJS.Timeout | undefined;
  /** 还没交到路由服务手上的回拨 socket（`close()` 时要掐掉；交出去的不归这一层） */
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

  /** 回拨：给某个 `attachId` 连一条 `/a` 上去，连上就 `attached` 然后交给路由服务 */
  const dialAttach = (attachId: string): void => {
    if (closed) return;
    const socket = new WebSocket(attachUrl, { headers: { authorization }, handshakeTimeout: HANDSHAKE_TIMEOUT_MS });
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
    socket.on("close", () => {
      dialingAttaches.delete(socket);
      if (handed || failed === undefined) return;
      options.log(`relay: attach failed (${failed})`);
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
          helloMessageSchema.parse({ type: "hello", hostId: options.hostId, hostVersion: options.hostVersion }),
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
        transition(
          "registered",
          message.replaced
            ? `relay: registered as ${message.hostId} (replaced the previous connection)`
            : `relay: registered as ${message.hostId}`,
        );
        heartbeat = setInterval(() => {
          if (socket.readyState !== WebSocket.OPEN) return;
          pongTimer = setTimeout(() => {
            // 5 s 一条 ping、3 s 不回 pong：对面僵住了（半开）——掐掉，走重连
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
        transition("stopped", `relay: the relay at ${controlUrl} rejected the key (401), stopped dialing`);
        return;
      }
      const reason = status !== undefined ? String(status) : failure ?? String(code);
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
