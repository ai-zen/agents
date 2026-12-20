import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { TrpcServe, type TrpcServeOptions } from "./TrpcServe.js";

export { LOOPBACK_ADDRESS, TrpcServe, requestHostShutdown } from "./TrpcServe.js";
export type { RelayDial, TrpcServeOptions } from "./TrpcServe.js";
export { listen } from "./listen.js";
export type { Listening, ListenOptions } from "./listen.js";
export { createHostApiRouter, hostRoutesOf, routeNames } from "./router.js";
export type { HostApiRouter } from "./router.js";
export { hostProcedure, hostStream } from "./t.js";
export type { ConnectionContext, HostApiContext, HostRoutes } from "./t.js";

export function trpcServe(options: TrpcServeOptions): Plugin {
  return {
    id: "trpc",
    install(app: App): void {
      const service = new TrpcServe(app, options);
      app.provide("trpc", () => service);
    },
  };
}
