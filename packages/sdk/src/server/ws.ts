import type { IncomingMessage } from "node:http";

import { getWSConnectionHandler } from "@trpc/server/adapters/ws";
import { WebSocket, WebSocketServer } from "ws";

import type { HostApiRouter } from "../plugins/trpc/router.js";
import type { ConnectionContext } from "../plugins/trpc/t.js";

export interface WsListenOptions {
  readonly host: string;

  readonly port: number;

  readonly routerOf: () => HostApiRouter;
  contextOf(connection: {
    readonly signal: AbortSignal;

    readonly connectionParams: Readonly<Record<string, string | undefined>> | null;
  }): ConnectionContext;
}

export interface WsListening {
  readonly port: number;

  close(): Promise<void>;

  accept(socket: WebSocket): void;
}

const ATTACHED_REQUEST = {
  url: "/?connectionParams=1",
  headers: {},
  method: "GET",
} as unknown as IncomingMessage;

export async function wsListen(options: WsListenOptions): Promise<WsListening> {
  const wss = new WebSocketServer({ host: options.host, port: options.port });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", reject);
  });

  const address = wss.address();
  if (address === null || typeof address === "string") {
    wss.close();
    throw new Error(`WebSocket 服务未返回端口：${String(address)}`);
  }

  const onConnection = (client: WebSocket, req: IncomingMessage): void => {
    getWSConnectionHandler({
      wss,
      router: options.routerOf(),
      createContext: ({ info }) =>
        options.contextOf({ signal: info.signal, connectionParams: info.connectionParams }),
    })(client, req);
  };

  wss.on("connection", (client, req) => onConnection(client, req));

  const accepted = new Set<WebSocket>();

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      for (const client of wss.clients) client.terminate();
      for (const client of accepted) client.terminate();
      await new Promise<void>((resolve, reject) => {
        wss.close((cause) => (cause === undefined ? resolve() : reject(cause)));
      });
    })();
    return closing;
  };

  const accept = (socket: WebSocket): void => {
    accepted.add(socket);
    socket.once("close", () => accepted.delete(socket));
    onConnection(socket, ATTACHED_REQUEST);
  };

  return { port: address.port, close, accept };
}
