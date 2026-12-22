import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { TrpcServe, type TrpcServeOptions } from "./TrpcServe.js";

export { LOOPBACK_ADDRESS, TrpcServe } from "./TrpcServe.js";
export type { RelayDial, TrpcServeDeps, TrpcServeOptions } from "./TrpcServe.js";
export { createHostApiRouter, hostRoutesOf, routeNames } from "./router.js";
export type { HostApiRouter } from "./router.js";
export { hostProcedure, hostStream } from "./t.js";
export type { ConnectionContext, HostApiContext, HostRoutes } from "./t.js";

export class TrpcPlugin implements Plugin {
  readonly id = "trpc";
  readonly requires = ["credentials"];

  constructor(private readonly options: TrpcServeOptions) {}

  async install(app: App): Promise<void> {
    app.trpc = new TrpcServe(app, this.options);
    await app.trpc.start();
  }

  async uninstall(app: App): Promise<void> {
    await app.trpc?.close();
  }
}
