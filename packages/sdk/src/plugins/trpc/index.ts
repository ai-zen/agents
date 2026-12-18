/**
 * tRPC/ws 出口这一颗插件（`TRD.md` §9 的 `trpc` 那一行）。
 *
 * 它提供两样，一起装上、一起消失：
 *
 * - `app.provide("trpc", …)`：根上那份服务（`TrpcServe`），端口与发现文件由它自己的 {@link TrpcServe.listen}
 *   打开，它在 `App.stop()` 的最后一步（`Modules.close`）被收掉；
 * - `host.shutdown` 那一格实现：`coreProcedures` 里那一条的默认答复是「这台宿主不会停」，因为 SDK 不
 *   知道「进程」是什么（`coreProcedures.ts` 的 `hostProcedures` 那一处注释写着这件事）。真宿主这一格
 *   由 {@link TrpcServe.listen} 盖掉，它把 `requestShutdown` 接在自己的选项上。
 *
 * 它**不登记任何过程**（`app.routes.register` 一格都不用它）：ws 出口放出去的就是过程表本身，没有哪一条
 * 过程只属于它。
 *
 * 它不带选项：地址、端口、中转那三格只有命令行说得出来，而这一颗插件两趟宿主都会装（`serve` 那一趟与
 * `acp` 那一趟都是这台 App 自己持有它），由哪一趟开这扇门在那一趟说了算。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { TrpcServe } from "./TrpcServe.js";

export { LOOPBACK_ADDRESS, TrpcServe } from "./TrpcServe.js";
export type { RelayDial, TrpcListenOptions } from "./TrpcServe.js";

export function trpcServe(): Plugin {
  return {
    id: "trpc",
    install(app: App): void {
      app.provide("trpc", () => new TrpcServe(app));
      // `install` 只做登记（`App.ts` 的 install 那一段）：绑端口、写发现文件、打五行都在
      // `TrpcServe.listen()` 里，因为在那之前 `App.start()` 还没把设置、配置与定义读进来
    },
  };
}
