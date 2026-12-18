/**
 * `@ai-zen/agents-sdk/server-client` 的入口：客户端那一侧的连接。
 *
 * 一条路读发现文件、探活、不在就拉起一台（`ensureHost`），一条路连上去并盯着它死没死
 * （`connectHost`），一条路把「换一台」接在那一条上面（`linkHost`），再把整条连接摆成按过程表派生的
 * 调用口（`hostApiOf`）——末了这三样接在一起就是 `connectHostApi`（给一个地址，交回调用口、连接与
 * 关得掉的把手）。业务不从这里出去 —— 用 `@ai-zen/agents-sdk` 的包根。
 *
 * 失败这一侧只有一套：宿主那一帧、连接断开、裸错误都折成 `ClientError`（`errors.ts`），按
 * `category` 与 `code` 分支；`HostFailure` / `HostGoneError` 是折之前的原物，留在 `cause` 上供日志读。
 *
 * 与 `@ai-zen/agents-sdk/server` 是一对：那一侧把过程表挂到 ws 上，这一侧按同一张表把调用发过去。
 * 两侧共用 `HostError` 那四格与发现文件那五格，所以读这一帧的代码只有一处要改。
 *
 * 发现文件那两格（`readHostFile` / `isProcessAlive`）也在这条子路径上：读一眼「谁在服务」是客户端最
 * 早做的一件事，不该为了它引 `@ai-zen/agents-sdk/server`（那一份带 `@trpc/server` 与 `ws`）。
 */
export { HostApiMismatch, hostApiOf } from "./hostApi.js";
export type { HostApi, HostApiOf, HostApiRoutes, HostTransport } from "./hostApi.js";
export { HostFailure, HostGoneError, isHostGone } from "./failures.js";
export { connectHost, hostTransportOf } from "./hostClient.js";
export type { HostClientOptions, HostConnection, HostStream, HostStreamEnd } from "./hostClient.js";
/**
 * 客户端这一侧的失败（`TRD.md` 附录五）：宿主那一帧、连接层、裸错误三条路都折成一个 `ClientError`，
 * 调用方按 `category` 与 `code` 分支。`connectHostApi` 交回的调用口上的失败一律是它。
 */
export { CONNECTION_LOST_CODE, ClientError, clientErrorOf, isClientError } from "./errors.js";
/**
 * 客户端那条路的入口：连接 × 传输 × 调用口，接线在 `connectHostApi.ts`。
 *
 * 只在 `@ai-zen/agents-sdk/server-client` 这一条子路径上放出来，不放包根：包根一引它就等于把 `ws`
 * 拖进客户端的产物（包根 `index.ts` 上那段注释说的是同一件事）。
 */
export { connectHostApi } from "./connectHostApi.js";
export type { ConnectedHostApi } from "./connectHostApi.js";
export { ensureHost } from "./ensureHost.js";
export type { EnsureHostOptions, HostAt, HostLaunchStage } from "./ensureHost.js";
export { linkHost } from "./hostLink.js";
export type { HostLink, HostLinkOptions } from "./hostLink.js";
/**
 * 发现文件那五格与一次探活，也在这条子路径上放一份：客户端只要读一眼「这台机器上谁在服务」，不该为此
 * 把宿主那一整套拖进来。`@ai-zen/agents-sdk/server` 那一份入口转的第一个东西是过程表那一路
 * （`server/trpc.ts`），引它就等于把 `@trpc/server` 与 `ws` 装进客户端；这里直接从 `HostFile.ts` 转出，
 * 那一份只碰 `node:fs` 与 zod。
 *
 * 实现只有一处（`server/HostFile.ts`），这一份是转出、不是副本：两处各写一份的话，发现文件那五格
 * 迟早只改一边，读到的那一侧会按旧形状判「没有谁在服务」。
 */
export { isProcessAlive, readHostFile } from "../server/HostFile.js";
export type { HostFileInfo } from "../server/HostFile.js";
/**
 * 本机实例那一串令牌的读数（`<数据根>/v2/run/token`）：客户端连本机宿主时交的就是它。
 *
 * 实现只有一处（`credential/local.ts`），这一份是转出：本机那一条链接（`linkHost`）自己读、自己交，
 * 客户端仓那一侧从这一格读到同一串 —— 两处各写一份的话，一边读的是带换行那一份、一边 `trim` 过，
 * 表现出来的就是「一边连得上、一边令牌无效」。
 */
export { localToken } from "../modules/credential/local.js";
