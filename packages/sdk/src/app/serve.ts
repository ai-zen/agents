/**
 * 一格 ws 服务：起一条能收 WebSocket 连接的服务、把路由挂上去、停它。
 *
 * `TRD.md §3.2` 的那一格 `serve`。换一个 ws 实现（`ws` 之外的、测试里的假服务、将来某个带 TLS 的）
 * 改的只有这一格的实现与装配方交进来的那一份：`server/` 里那一层拿到的只是「一条起来了的服务」，
 * 它不认识 `WebSocketServer`，也不认识 `applyWSSHandler`。
 *
 * 为什么把「挂路由」也放进这一格而不是留在 `server/trpc.ts`：tRPC 的 ws 适配器要的是一台具体的 ws
 * 服务（`applyWSSHandler({ wss, ... })`），把它留在外面的话，换实现时外面那一层也得跟着改 —— 那就不
 * 是「换一格」了。
 */
import type { WebSocket } from "ws";

import type { ConnectionContext, HostApiRouter } from "../server/trpc.js";

/** 起一条服务要的那几样：听哪儿由产品决定，挂什么由过程表决定 */
export interface ServeListen {
  /** 监听地址（`127.0.0.1` / `0.0.0.0` / 一个具体网卡） */
  readonly host: string;
  /** 监听端口；`0` 表示由系统挑一个，实际那一个是 {@link Serving.port} */
  readonly port: number;
  /** 挂上去的那条路由（过程表折出来的那一张） */
  readonly router: HostApiRouter;
  /**
   * 一条连接的现场：根、「这条连接还在不在」，以及客户端在握手时交上来的那一格令牌。
   * 由 `server/` 那一侧给 —— 这一格不知道根上有哪些域，也不需要知道；它只把 ws 客户端开会时说
   * 的那几格原样抬上来，那一串认不认由 `server/` 那一层判。
   */
  contextOf(connection: {
    readonly signal: AbortSignal;
    /** 握手那一帧里客户端交的几格（值是字符串）；没交是 `null` */
    readonly connectionParams: Readonly<Record<string, string | undefined>> | null;
  }): ConnectionContext;
}

/**
 * 一条起来了的服务。停它由 {@link Serving.close}，重复调用是同一趟。
 *
 * `accept` 是第二个出口：把一条**已经连好了**的 ws socket 交进同一扇门（宿主的这一份实现是
 * `server/ws.ts` 那个连接处理器）—— 中转那一路就是宿主自己连出去、再把那条 socket 领回来当连接用。
 * 它与本地监听那个出口走的是同一张路由、同一道闸，只是入口不同（两份出口一个门）。
 */
export interface Serving {
  /** 真的绑上的那一个端口：`port: 0` 时只有这里知道实际是哪一个 */
  readonly port: number;
  /** 只停服务这一层：断连、关服务（两个出口收下的连接都断） */
  close(): Promise<void>;
  /** 把一条已经连好的 ws socket 交给同一份路由器服务（本地监听以外的那一个出口） */
  accept(socket: WebSocket): void;
}

/** 可替换的 ws 后端 */
export interface Serve {
  listen(options: ServeListen): Promise<Serving>;
}
