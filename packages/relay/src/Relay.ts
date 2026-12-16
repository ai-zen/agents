/**
 * 中转本体：一个端口上的三条 ws 路径（`/c` 控制、`/a` 宿主回拨数据、`/h/<hostId>` 客户端）＋ `GET /healthz`。
 *
 * 它是**盲管道**：不解析任何一帧 tRPC、不落任何东西、不排队不缓冲；一个客户端连上来就 `pause`（socket 层
 * 流控，不是应用层缓冲），等宿主 `/a` 上来认领之后把两端缝上、`resume`，此后双向逐帧原样转发。
 *
 * TLS 由反向代理终止（与 `packages/host/src/cli.ts` 那一档同口径：对外只说文明 WebSocket，要加密就在前面
 * 套一层反代）——这里不引 tls、不开 HTTPS。
 *
 * 认证只有一处：`/c` 与 `/a` 的升级请求头 `authorization: Bearer <key>`，拿 SHA-256 之后 `timingSafeEqual`
 * 比（不比明文，也不因长度不同早退）。不认的连接在**升级阶段**就拒（`401`），不收下再说 —— 一个没凭证的
 * 连接不进任何一张表。`/h/<hostId>` **不验**（v1 盲管道：客户端的令牌在 tRPC 握手那一帧里，中转不碰）。
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { WebSocket, WebSocketServer, type RawData } from "ws";

import { Online, type HostSlot, type Retired } from "./Online.js";
import {
  ATTACH_PATH,
  ATTACH_TTL_MS,
  CLOSE_GOING_AWAY,
  CLOSE_POLICY,
  CLOSE_REPLACED,
  CLOSE_UNKNOWN_ATTACH,
  CLIENT_PATH_PREFIX,
  CONTROL_HEARTBEAT_MS,
  CONTROL_PATH,
  CONTROL_PONG_WAIT_MS,
  HEALTH_PATH,
  HELLO_TIMEOUT_MS,
  attachMessageSchema,
  attachedMessageSchema,
  decodeFrame,
  hostIdOfClientPath,
  hostIdSchema,
  parseControlMessage,
  registeredMessageSchema,
} from "./protocol.js";

export interface RelayOptions {
  /** 监听地址（`127.0.0.1` / `0.0.0.0` / 一张网卡）：产品决定，命令行给 */
  readonly host: string;
  /** 监听端口；`0` 表示由系统挑一个 */
  readonly port: number;
  /** 预共享密钥：宿主 `/c` 与 `/a` 都要在升级请求头里带上它 */
  readonly key: string;
  /** 一行一条的去处（连接事件与 hostId，**不记**密钥、attachId、任何载荷） */
  readonly log: (line: string) => void;
}

export interface Relay {
  /** 真的绑上的那一个端口 */
  readonly port: number;
  /** 停：断掉所有连接、关监听。重复调用是同一趟 */
  close(): Promise<void>;
}

/** 停在退出时用、不因这条定时器把进程留住 */
function unref(timer: NodeJS.Timeout): void {
  timer.unref?.();
}

function digestOf(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

/** 一次 `ws.close(code)`：只在还能关的时候关；连还在握手里的直接掐 */
function closeWith(socket: WebSocket, code: number): void {
  if (socket.readyState === WebSocket.OPEN) socket.close(code);
  else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
}

/** 对端给的关闭码照抄，但协议不许把 1005 / 1006 之类塞回线上；不认的一律按 1000 */
function forwardableCloseCode(code: number): number {
  return code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000;
}

export async function startRelay(options: RelayOptions): Promise<Relay> {
  const online = new Online();
  const keyDigest = digestOf(options.key);
  /** 每一条收下的 ws 连接（含 `/c`、`/a`、`/h/...`）：`close()` 要能把它们全断掉 */
  const sockets = new Set<WebSocket>();
  const wss = new WebSocketServer({ noServer: true });

  const authorized = (req: IncomingMessage): boolean => {
    const header = req.headers["authorization"];
    if (typeof header !== "string") return false;
    if (!header.startsWith("Bearer ")) return false;
    const presented = digestOf(header.slice("Bearer ".length));
    return presented.length === keyDigest.length && timingSafeEqual(presented, keyDigest);
  };

  const reject = (socket: Duplex, status: number, text: string): void => {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
    socket.destroy();
  };

  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer, next: (ws: WebSocket) => void): void => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      ws.once("close", () => sockets.delete(ws));
      next(ws);
    });
  };

  /** 收掉一整批（顶号 / 控制连接断了）：先客户端与数据连接（走开），再控制连接（可能带 4001） */
  const retire = (retired: Retired, controlCode: number): void => {
    for (const entry of retired.pending) closeWith(entry.client, CLOSE_GOING_AWAY);
    for (const client of retired.clients) closeWith(client, CLOSE_GOING_AWAY);
    for (const data of retired.data) closeWith(data, CLOSE_GOING_AWAY);
    closeWith(retired.control, controlCode);
  };

  /** `/c`：一条控制连接的一生（等 `hello` → 登记 → 心跳 → 断） */
  const onControl = (ws: WebSocket): void => {
    let hostId: string | undefined;
    let epoch = 0;
    /** 这条控制连接为什么断的（只进那行日志）：'close' / 'heartbeat' */
    let reason = "close";
    let heartbeat: NodeJS.Timeout | undefined;
    let pongTimer: NodeJS.Timeout | undefined;

    const stopTimers = (): void => {
      if (heartbeat !== undefined) clearInterval(heartbeat);
      if (pongTimer !== undefined) clearTimeout(pongTimer);
      heartbeat = undefined;
      pongTimer = undefined;
    };

    const helloDeadline = setTimeout(() => {
      if (hostId === undefined) {
        ws.close(CLOSE_POLICY, "no hello");
      }
    }, HELLO_TIMEOUT_MS);
    unref(helloDeadline);

    const startHeartbeat = (): void => {
      heartbeat = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        pongTimer = setTimeout(() => {
          // 发了 ping 一个来回都没回：对面僵住了（半开）。摘掉它，把这个 epoch 的东西全收掉。
          reason = "heartbeat";
          ws.terminate();
        }, CONTROL_PONG_WAIT_MS);
        unref(pongTimer);
        ws.ping();
      }, CONTROL_HEARTBEAT_MS);
      unref(heartbeat);
    };

    ws.on("pong", () => {
      if (pongTimer === undefined) return;
      clearTimeout(pongTimer);
      pongTimer = undefined;
    });

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (hostId !== undefined) {
        // 登记之后宿主在控制连接上不再说话：多一帧就是协议不合法
        ws.close(CLOSE_POLICY, "unexpected control message");
        return;
      }
      const message = isBinary ? undefined : parseControlMessage(decodeFrame(data));
      if (message === undefined || message.type !== "hello") {
        ws.close(CLOSE_POLICY, "expected hello");
        return;
      }
      clearTimeout(helloDeadline);
      hostId = message.hostId;
      const { slot, retired } = online.register(hostId, ws);
      epoch = slot.epoch;
      if (retired !== undefined) {
        retire(retired, CLOSE_REPLACED);
        options.log(`host gone hostId=${hostId} reason=replaced`);
      }
      ws.send(
        JSON.stringify(
          registeredMessageSchema.parse({ type: "registered", hostId, replaced: retired !== undefined }),
        ),
      );
      options.log(
        `host registered hostId=${hostId} hostVersion=${message.hostVersion} replaced=${retired !== undefined}`,
      );
      startHeartbeat();
    });

    ws.on("close", () => {
      clearTimeout(helloDeadline);
      stopTimers();
      if (hostId === undefined) return;
      // 被顶号那一台：`register` 那一步已经收过它这一 epoch 并把新 epoch 登上了，这里 unregister 认不出旧
      // epoch，返回 undefined —— 不重复收、也不重复记一行
      const retired = online.unregister(hostId, epoch);
      if (retired === undefined) return;
      options.log(`host gone hostId=${hostId} reason=${reason}`);
      retire(retired, CLOSE_GOING_AWAY);
    });

    ws.on("error", () => {
      // 错误之后 `ws` 自己会发 close；这里只接住，免得未处理的 'error' 把进程带走
    });
  };

  /** 把宿主那条数据连接与客户端那条缝上，此后逐帧原样转发（`isBinary` 照抄，不解析、不加头） */
  const stitch = (slot: HostSlot, client: WebSocket, host: WebSocket): void => {
    slot.data.add(host);
    slot.clients.add(client);

    let ended = false;
    const end = (code: number): void => {
      if (ended) return;
      ended = true;
      slot.data.delete(host);
      slot.clients.delete(client);
      closeWith(host, forwardableCloseCode(code));
      closeWith(client, forwardableCloseCode(code));
    };

    const forward = (from: WebSocket, to: WebSocket): ((data: RawData, isBinary: boolean) => void) => {
      return (data: RawData, isBinary: boolean) => {
        if (to.readyState !== WebSocket.OPEN) return;
        to.send(data, { binary: isBinary });
      };
    };

    host.on("message", forward(host, client));
    client.on("message", forward(client, host));
    host.on("close", (code: number) => end(code));
    client.on("close", (code: number) => end(code));
    host.on("error", () => end(1006));
    client.on("error", () => end(1006));

    // 客户端那条是 `pause` 过的（见 onClient）：配上之后放行，此后它发的每一帧都直达宿主
    client.resume();
  };

  /** `/a`：宿主为某个客户端回拨出来的数据连接，第一帧 `attached { attachId }` 认领 */
  const onAttach = (ws: WebSocket): void => {
    let armed = true;
    const deadline = setTimeout(() => {
      if (!armed) return;
      armed = false;
      ws.close(CLOSE_UNKNOWN_ATTACH, "no attached");
    }, ATTACH_TTL_MS);
    unref(deadline);

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (!armed) return;
      armed = false;
      clearTimeout(deadline);
      const parsed = isBinary ? undefined : attachedMessageSchema.safeParse(decodeFrame(data));
      if (parsed === undefined || !parsed.success) {
        ws.close(CLOSE_POLICY, "expected attached");
        return;
      }
      const taken = online.takePending(parsed.data.attachId);
      if (taken === undefined) {
        options.log("client attach rejected reason=unknown-attach");
        ws.close(CLOSE_UNKNOWN_ATTACH, "unknown attach");
        return;
      }
      options.log(`client attached hostId=${taken.slot.hostId}`);
      stitch(taken.slot, taken.pending.client, ws);
    });

    ws.on("close", () => {
      clearTimeout(deadline);
    });
    ws.on("error", () => {
      // 同上：只接住
    });
  };

  /** `/h/<hostId>`：一个客户端进来了 —— `pause`、登记一个待配对、把 `attachId` 发给宿主 */
  const onClient = (ws: WebSocket, hostId: string): void => {
    const slot = online.slotOf(hostId);
    if (slot === undefined) {
      ws.close(CLOSE_GOING_AWAY);
      return;
    }
    // socket 层流控：客户端连上就发的那一帧 `connectionParams` 要留到宿主接上之后
    ws.pause();
    const attachId = randomBytes(16).toString("base64url");
    online.addPending({
      attachId,
      hostId,
      epoch: slot.epoch,
      client: ws,
      expiresAt: Date.now() + ATTACH_TTL_MS,
    });
    slot.control.send(JSON.stringify(attachMessageSchema.parse({ type: "attach", attachId })));
    options.log(`client connected hostId=${hostId}`);

    const deadline = setTimeout(() => {
      const dropped = online.dropPending(attachId);
      if (dropped === undefined) return;
      options.log(`client attach expired hostId=${hostId}`);
      closeWith(ws, CLOSE_GOING_AWAY);
    }, ATTACH_TTL_MS);
    unref(deadline);

    ws.once("close", () => {
      clearTimeout(deadline);
      online.dropPending(attachId);
    });
    ws.on("error", () => {
      // 只接住
    });
  };

  const pathnameOf = (req: IncomingMessage): string => {
    try {
      return new URL(req.url ?? "/", "http://relay").pathname;
    } catch {
      return "";
    }
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "GET" && pathnameOf(req) === HEALTH_PATH) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("ok\n");
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found\n");
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = pathnameOf(req);
    if (pathname === CONTROL_PATH) {
      if (!authorized(req)) return reject(socket, 401, "Unauthorized");
      return upgrade(req, socket, head, onControl);
    }
    if (pathname === ATTACH_PATH) {
      if (!authorized(req)) return reject(socket, 401, "Unauthorized");
      return upgrade(req, socket, head, onAttach);
    }
    if (pathname.startsWith(CLIENT_PATH_PREFIX)) {
      const hostId = hostIdOfClientPath(pathname);
      if (hostId === undefined || !hostIdSchema.safeParse(hostId).success) {
        return reject(socket, 404, "Not Found");
      }
      if (online.slotOf(hostId) === undefined) return reject(socket, 503, "Service Unavailable");
      return upgrade(req, socket, head, (ws) => onClient(ws, hostId));
    }
    reject(socket, 404, "Not Found");
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (cause: Error): void => {
      server.off("listening", onListening);
      reject(cause);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port, options.host);
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error(`中转没有交回一个端口：${String(address)}`);
  }

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing !== undefined) return closing;
    closing = (async () => {
      for (const ws of [...sockets]) ws.terminate();
      await new Promise<void>((resolve, reject) => {
        server.close((cause) => (cause === undefined ? resolve() : reject(cause)));
      });
    })();
    return closing;
  };

  return { port: address.port, close };
}
