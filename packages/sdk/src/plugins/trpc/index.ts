/**
 * tRPC/ws 出口这一颗插件（`TRD.md` §9 的 `trpc` 那一行）。
 *
 * 它提供两样，一起装上、一起消失：
 *
 * - `app.provide("trpc", …)`：根上那份服务（`TrpcServe`），它自己会 `start()` / `close()`，因此
 *   `App.start()` 与 `App.stop()` 的最后一步（`Modules.start` / `Modules.close`）把它起起来、收掉；
 * - `host.shutdown` 那一格实现：`coreProcedures` 里那一条的默认答复是「这台宿主不会停」，因为 SDK 不
 *   知道「进程」是什么（`coreProcedures.ts` 的 `hostProcedures` 那一处注释写着这件事）。真宿主这一格
 *   由这一颗盖掉，它把 `requestShutdown` 接在自己的选项上。
 *
 * 它**不登记任何过程**（`app.routes.register` 一格都不用它）：ws 出口放出去的就是过程表本身，没有哪一条
 * 过程只属于它。
 *
 * 它是工厂而不是现成的常量，因为有两样东西只有宿主说得出来：监听地址与端口（命令行旗标的解析结果），
 * 以及 `requestShutdown` 那一格进程能力。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { LOOPBACK_ADDRESS, TrpcServe, type RelayDial, type TrpcServeOptions } from "./TrpcServe.js";

export { LOOPBACK_ADDRESS, TrpcServe } from "./TrpcServe.js";
export type { RelayDial, TrpcServeOptions } from "./TrpcServe.js";

export function trpcServe(options: TrpcServeOptions): Plugin {
  return {
    id: "trpc",
    install(app: App): void {
      const service = new TrpcServe(app, options);
      app.provide("trpc", () => service);
      // `install` 只做登记（`App.ts` 的 install 那一段）：绑端口、写发现文件、打五行都在
      // `TrpcServe.start()` 里，因为在那之前 `App.start()` 还没把设置、配置与定义读进来
    },
  };
}
