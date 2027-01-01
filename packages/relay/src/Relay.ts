import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { WebSocket, WebSocketServer, type RawData } from "ws";

import { heartbeatOf } from "./heartbeat.js";
import { Online, type HostSlot, type Retired } from "./Online.js";
import {
  ATTACH_PATH,
  ATTACH_TTL_MS,
  CLOSE_GOING_AWAY,
  CLOSE_POLICY,
  CLOSE_REPLACED,
  CLOSE_UNKNOWN_ATTACH,
  CLIENT_PATH_PREFIX,
  CONTROL_PATH,
  HEALTH_PATH,
  HELLO_TIMEOUT_MS,
  attachMessageSchema,
  attachedMessageSchema,
  decodeFrame,
  hostIdOfClientPath,
  parseControlMessage,
  registeredMessageSchema,
} from "./protocol.js";

export interface RelayOptions {
  readonly host: string;

  readonly port: number;

  readonly key: string;

  readonly log: (line: string) => void;
}

export interface Relay {
  readonly port: number;

  close(): Promise<void>;
}

interface RelayRuntime {
  readonly options: RelayOptions;
  readonly online: Online;
  readonly wss: WebSocketServer;
  readonly sockets: Set<WebSocket>;
  readonly keyDigest: Buffer;
}

function unref(timer: NodeJS.Timeout): void {
  timer.unref?.();
}

function digestOf(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

function closeWith(socket: WebSocket, code: number): void {
  if (socket.readyState === WebSocket.OPEN) socket.close(code);
  else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
}

function forwardableCloseCode(code: number): number {
  return code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000;
}

function authorized(runtime: RelayRuntime, req: IncomingMessage): boolean {
  const header = req.headers["authorization"];
  if (typeof header !== "string") return false;
  if (!header.startsWith("Bearer ")) return false;
  const presented = digestOf(header.slice("Bearer ".length));
  return (
    presented.length === runtime.keyDigest.length && timingSafeEqual(presented, runtime.keyDigest)
  );
}

function reject(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
  socket.destroy();
}

function upgrade(
  runtime: RelayRuntime,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  next: (ws: WebSocket) => void,
): void {
  runtime.wss.handleUpgrade(req, socket, head, (ws) => {
    runtime.sockets.add(ws);
    ws.once("close", () => runtime.sockets.delete(ws));
    next(ws);
  });
}

function retire(retired: Retired, controlCode: number): void {
  for (const entry of retired.pending) closeWith(entry.client, CLOSE_GOING_AWAY);
  for (const client of retired.clients) closeWith(client, CLOSE_GOING_AWAY);
  for (const data of retired.data) closeWith(data, CLOSE_GOING_AWAY);
  closeWith(retired.control, controlCode);
}

function onControl(runtime: RelayRuntime, ws: WebSocket): void {
  const { online, options } = runtime;
  let hostId: string | undefined;
  let epoch = 0;

  let reason = "close";
  const heartbeat = heartbeatOf(ws, {
    onTimeout: () => {
      reason = "heartbeat";
    },
  });

  const helloDeadline = setTimeout(() => {
    if (hostId === undefined) {
      ws.close(CLOSE_POLICY, "no hello");
    }
  }, HELLO_TIMEOUT_MS);
  unref(helloDeadline);

  ws.on("message", (data: RawData, isBinary: boolean) => {
    if (hostId !== undefined) {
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
        registeredMessageSchema.parse({
          type: "registered",
          hostId,
          replaced: retired !== undefined,
        }),
      ),
    );
    options.log(
      `host registered hostId=${hostId} hostVersion=${message.hostVersion} replaced=${retired !== undefined}`,
    );
    heartbeat.start();
  });

  ws.on("close", () => {
    clearTimeout(helloDeadline);
    heartbeat.stop();
    if (hostId === undefined) return;

    const retired = online.unregister(hostId, epoch);
    if (retired === undefined) return;
    options.log(`host gone hostId=${hostId} reason=${reason}`);
    retire(retired, CLOSE_GOING_AWAY);
  });

  ws.on("error", () => {});
}

function stitch(slot: HostSlot, client: WebSocket, host: WebSocket): void {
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

  const forward = (
    from: WebSocket,
    to: WebSocket,
  ): ((data: RawData, isBinary: boolean) => void) => {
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

  client.resume();
}

function onAttach(runtime: RelayRuntime, ws: WebSocket): void {
  const { online, options } = runtime;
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
  ws.on("error", () => {});
}

function onClient(runtime: RelayRuntime, ws: WebSocket, hostId: string): void {
  const { online, options } = runtime;
  const slot = online.slotOf(hostId);
  if (slot === undefined) {
    ws.close(CLOSE_GOING_AWAY);
    return;
  }

  ws.pause();
  const attachId = randomBytes(16).toString("base64url");
  online.addPending({
    attachId,
    hostId,
    epoch: slot.epoch,
    client: ws,
    expires_at: Date.now() + ATTACH_TTL_MS,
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
  ws.on("error", () => {});
}

function pathnameOf(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? "/", "http://relay").pathname;
  } catch {
    return "";
  }
}

function handleRequest(req: IncomingMessage, res: ServerResponse): void {
  if (req.method === "GET" && pathnameOf(req) === HEALTH_PATH) {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("ok\n");
    return;
  }
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("not found\n");
}

function handleUpgrade(
  runtime: RelayRuntime,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): void {
  const pathname = pathnameOf(req);
  if (pathname === CONTROL_PATH) {
    if (!authorized(runtime, req)) return reject(socket, 401, "Unauthorized");
    return upgrade(runtime, req, socket, head, (ws) => onControl(runtime, ws));
  }
  if (pathname === ATTACH_PATH) {
    if (!authorized(runtime, req)) return reject(socket, 401, "Unauthorized");
    return upgrade(runtime, req, socket, head, (ws) => onAttach(runtime, ws));
  }
  if (pathname.startsWith(CLIENT_PATH_PREFIX)) {
    const hostId = hostIdOfClientPath(pathname);
    if (hostId === undefined) {
      return reject(socket, 404, "Not Found");
    }
    if (runtime.online.slotOf(hostId) === undefined) {
      return reject(socket, 503, "Service Unavailable");
    }
    return upgrade(runtime, req, socket, head, (ws) => onClient(runtime, ws, hostId));
  }
  reject(socket, 404, "Not Found");
}

export async function startRelay(options: RelayOptions): Promise<Relay> {
  const runtime: RelayRuntime = {
    options,
    online: new Online(),
    wss: new WebSocketServer({ noServer: true }),
    sockets: new Set(),
    keyDigest: digestOf(options.key),
  };

  const server = createServer(handleRequest);

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    handleUpgrade(runtime, req, socket, head);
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
    throw new Error(`the relay returned no port: ${String(address)}`);
  }

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing !== undefined) return closing;
    closing = (async () => {
      for (const ws of [...runtime.sockets]) ws.terminate();
      await new Promise<void>((resolve, reject) => {
        server.close((cause) => (cause === undefined ? resolve() : reject(cause)));
      });
    })();
    return closing;
  };

  return { port: address.port, close };
}
