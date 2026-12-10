/** 宿主的线上服务：一个 WebSocket 服务加一条从过程表派生的 tRPC 路由器。 */
import { applyWSSHandler } from "@trpc/server/adapters/ws";
import { WebSocketServer } from "ws";

import { coreHandlers, coreProcedures, type App, type HandlerContext } from "@ai-zen/agents-sdk";
import { buildRouter } from "./router.js";

export interface ServingHost {
  /** 客户端连过来的地址 */
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

/**
 * 起来一台宿主，交回它的地址。服务的是核心过程表；模块的过程由模块在装的时候并进路由器。
 * 这里会出什么错：端口被同机另一台宿主占着时，listen 那一步报错，调用方要按启动失败收场。
 */
export async function serveHost(options: {
  app: App;
  host: string;
  port: number;
  log?: (line: string) => void;
}): Promise<ServingHost> {
  const { app, host, port, log } = options;

  const router = buildRouter(app, coreProcedures, coreHandlers(app));

  const wss = new WebSocketServer({ host, port });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", reject);
  });

  const address = wss.address();
  if (address === null || typeof address === "string") {
    wss.close();
    throw new Error(`WebSocket 服务没有交回一个端口：${String(address)}`);
  }
  const actualPort = address.port;

  applyWSSHandler({
    wss,
    router,
    createContext: (): HandlerContext => ({ app }),
  });

  const url = `ws://${host}:${actualPort}`;
  log?.(`listening on ${url}`);

  return {
    url,
    port: actualPort,
    async close(): Promise<void> {
      // 先断连接再关服务：关服务那一步只等自己，不等对端
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve, reject) => {
        wss.close((cause) => (cause === undefined ? resolve() : reject(cause)));
      });
    },
  };
}
