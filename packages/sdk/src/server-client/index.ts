export { connectHost } from "./hostClient.js";
export { ensureHost, hostLogFile, runningHost } from "./ensureHost.js";
export type { EnsureHostOptions, HostAt, HostLaunchStage } from "./ensureHost.js";
export { localHostOf } from "./localHost.js";
export type { LocalHostLookup } from "./localHost.js";
export { hostApiRouter } from "../plugins/trpc/router.js";
export type { HostRouter } from "../plugins/trpc/router.js";

// 类身份（instanceof）与取无类型客户端用的符号都长在 @trpc/client 的那一个模块实例上：
// 装出两份时（link:/pnpm 各自一份）消费方认类、拆代理都得用 SDK 同一份，因此在这里一并转出。
export { TRPCClientError, getUntypedClient, isTRPCClientError } from "@trpc/client";
export type { TRPCClient, TRPCWebSocketClient } from "@trpc/client";

export { isProcessAlive, readHostFile } from "./hostFile.js";
export type { HostFileInfo } from "./hostFile.js";

export { localToken } from "../plugins/credentials/local.js";
