import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { TrpcServe, type TrpcServeOptions } from "./TrpcServe.js";

export { LOOPBACK_ADDRESS, TrpcServe } from "./TrpcServe.js";
export type { RelayDial, TrpcServeOptions } from "./TrpcServe.js";

export function trpcServe(options: TrpcServeOptions): Plugin {
  return {
    id: "trpc",
    install(app: App): void {
      const service = new TrpcServe(app, options);
      app.provide("trpc", () => service);

    },
  };
}
