/**
 * `serve` 那一格的默认实现：一条真的 `ws` 服务 + tRPC 的 ws 适配器 —— **两个出口、一扇门**。
 *
 * 1. **监听那个出口**（一直有）：`new WebSocketServer({ host, port })`，它的 `connection` 事件把连接交进门；
 * 2. **回拨那个出口**（中转那一路）：宿主自己连出去拿到一条 socket，由 {@link Serving.accept} 把它交进
 *    同一扇门 —— 宿主在中转登记之后，中转每送来一个客户端就叫宿主回拨一条数据连接，那就是这里的 socket。
 *
 * 门是 `@trpc/server/adapters/ws` 的 `getWSConnectionHandler(options)`：它返回
 * `(client: WebSocket, req: IncomingMessage) => void`，而 `applyWSSHandler` 本来只是
 * 「`wss.on("connection", (client, req) => onConnection(client, req))` ＋ 一个 broadcast」那一层壳
 *（`@trpc/server/dist/ws-wGWhWH7d.mjs:655-661`）。所以「认一条连接」这一层本来就是与 socket 来源无关的；
 * 这里要做的只是把那层壳拆掉、多留一个 `accept`。
 *
 * 两个出口因此共用同一份路由、同一道每调用一次的令牌闸、同一份失败帧与现场（都在
 * `server/trpc.ts` 那一棵上）—— 不在回拨那条路上另开一套。
 *
 * 这一份为什么在 SDK 里：`applyWSSHandler` 认的就是 `WebSocketServer` 那一台服务，换一个 ws 实现
 * 时它也要跟着换 —— 留在 `server/trpc.ts` 里，换实现就得改它以外的东西。
 */
import type { IncomingMessage } from "node:http";

import { getWSConnectionHandler } from "@trpc/server/adapters/ws";
import { WebSocket, WebSocketServer } from "ws";

import type { Serve } from "../app/serve.js";

/**
 * `accept` 交给 tRPC 的连接处理器时那个 `req` 参数：那条 socket 是宿主**自己连出去**拿回来的，
 * 没有一条真的 HTTP 请求可交。
 *
 * 只填它真会读的两格（`@trpc/server/dist/node-http-Bh_IStaB.mjs:76-88` 的 `createURL` 读 `req.url` 与
 * `req.headers`）：
 * - `url` 里那个 `?connectionParams=1` 是适配器用来判「要不要等握手帧里的 `connectionParams`」的标记
 *   （`ws-wGWhWH7d.mjs:248`）。本仓的客户端**永远**把令牌放在那一帧里（`server-client/hostClient.ts` 的
 *   `connectionParams`），而中转是盲管道、不会把客户端的请求行转达过来（它不解析任何一帧），所以由宿主
 *   这一侧自己写死这个标记，而不是去信别人送的 URL。
 */
const ATTACHED_REQUEST = {
  url: "/?connectionParams=1",
  headers: {},
  method: "GET",
} as unknown as IncomingMessage;

export function wsServe(): Serve {
  return {
    async listen(options) {
      const wss = new WebSocketServer({ host: options.host, port: options.port });
      await new Promise<void>((resolve, reject) => {
        wss.once("listening", () => resolve());
        wss.once("error", reject);
      });

      const address = wss.address();
      if (address === null || typeof address === "string") {
        wss.close();
        throw new Error(`WebSocket 服务没有交回一个端口：${String(address)}`);
      }

      /**
       * 现场三格：根、「这条连接还在不在」，以及客户端在握手那一帧里交上来的令牌。
       *
       * 那个信号取 `info.signal`，也就是 ws 适配器在**连接**上那一个：它随 socket 关闭而中止。tRPC 交给
       * resolver 的那一格（`opts.signal`）是每条消息一个的，只有 `subscription.stop` 会中止它 —— 一个正在
       * 跑的 mutation 客户端断开时它不会响，所以不能用那一格。
       *
       * 令牌那一格也取连接上那一份（`info.connectionParams`）：客户端把它放在握手帧里（`connectionParams`
       * 那一格，值是字符串），一次连接交一次，此后这条连接上的每一条消息都用它。**不走 URL 查询串**：
       * 查询串会进访问日志与代理的日志，而这一格只需要在连接建立那一刻出现一次。
       */
      const onConnection = getWSConnectionHandler({
        // `getWSConnectionHandler` 的声明借的是 `WSSHandlerOptions`（多一格 `wss`），而它在运行期只读
        // `router` / `createContext`（`keepAlive` 本仓不开）—— 手里正好有那一台，照声明交给它，
        // 不再写一层断言去假一个形状。它与这台服务的绑定就只剩下面那一行 `wss.on("connection")`。
        wss,
        router: options.router,
        createContext: ({ info }) =>
          options.contextOf({ signal: info.signal, connectionParams: info.connectionParams }),
      });

      wss.on("connection", (client, req) => onConnection(client, req));

      /**
       * 从 `accept` 收进来的那些 socket：`wss.clients` 不认识它们（它们不是这台 `WebSocketServer`
       * 收下的），收尾那一趟光断 `wss.clients` 会漏掉它们 —— 漏掉就是收尾时还挂着一条到中转的 socket。
       */
      const accepted = new Set<WebSocket>();

      /**
       * 停监听：先断连接再关服务（关服务那一步只等自己，不等对端），且只做一次 —— 收尾那一路与
       * 调用方的 `close()` 都可能走到这里。
       */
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
    },
  };
}
