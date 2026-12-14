/**
 * `serve` 那一格的默认实现：一条真的 `ws` 服务 + tRPC 的 ws 适配器。
 *
 * 产品交的就是这一份（`packages/host/src/index.ts` 的 `assemble`），自验脚本不起服务、不交它。
 *
 * 为什么这两件事在这一份里：`applyWSSHandler` 认的就是 `WebSocketServer` 那一台服务，换一个 ws 实现
 * 时它也要跟着换 —— 把它放在 `server/trpc.ts` 里，换实现就得改 `server/trpc.ts` 以外的东西。
 */
import { applyWSSHandler } from "@trpc/server/adapters/ws";
import { WebSocketServer } from "ws";

import type { Serve } from "../app/serve.js";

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
       * 停监听：先断连接再关服务（关服务那一步只等自己，不等对端），且只做一次 —— 收尾那一路与
       * 调用方的 `close()` 都可能走到这里。
       */
      let closing: Promise<void> | undefined;
      const close = (): Promise<void> => {
        closing ??= (async () => {
          for (const client of wss.clients) client.terminate();
          await new Promise<void>((resolve, reject) => {
            wss.close((cause) => (cause === undefined ? resolve() : reject(cause)));
          });
        })();
        return closing;
      };

      applyWSSHandler({
        wss,
        router: options.router,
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
        createContext: ({ info }) =>
          options.contextOf({ signal: info.signal, connectionParams: info.connectionParams }),
      });

      return { port: address.port, close };
    },
  };
}
