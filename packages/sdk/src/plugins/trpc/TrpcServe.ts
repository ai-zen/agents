/**
 * tRPC/ws 那个出口：这台 App 在一条 WebSocket 上说过程表里的那几条。
 *
 * 它与 ACP/stdio 那个出口并列，两者都是这台 App 的入口而不是它的主人：`trpcServe()` 交给 `App.install`
 * 的是一颗插件，插件在 `install` 里只调用 `app.provide("trpc", …)` 登记这个服务，真正的起停在
 * `App.start()` 与 `App.stop()` 的最后一步（`Modules.start` / `Modules.close`）。
 *
 * 这里做的那几件事全是「服务器要而 App 不知道」之外的：监听地址与端口由调用方在这颗插件的选项里给
 * （它们是命令行旗标的解析结果），而发现文件的位置、本机令牌的位置、版本号、日志去处都从根上取
 * （`app.paths` / `app.versions` / `app.log`）。
 */
import type { WebSocket } from "ws";

import type { App } from "../../app/App.js";
import { Credentials } from "../../credential/Credentials.js";
import { ensureLocalToken } from "../../credential/local.js";
import { pathsFor } from "../../host/paths.js";
import { coreHandlers, coreProcedures } from "../../link/coreProcedures.js";
import { clearHostFile } from "../../server/HostFile.js";
import { listen, type Listening } from "../../server/trpc.js";

/** 本机实例只监听回环地址：`serve` 的 `--host` 缺省值在这里，判断「这一台是本机实例」也用这一格 */
export const LOOPBACK_ADDRESS = "127.0.0.1";

/**
 * 中转那一路的接线：给了就拨。`accept` 是这条 ws 服务的第二扇门（中转每送来一个客户端，宿主回拨一条
 * socket 从这里交进同一张路由），`log` 是写一行日志的去处。
 *
 * 为什么由调用方接进来而不是这一层自己拨：拨号那一份正文住在 `packages/host`（`relay/RelayLink.ts`），
 * 而这一颗插件在 SDK 里 —— SDK 不认识中转那一路。
 */
export type RelayDial = (
  accept: (socket: WebSocket) => void,
  log: (line: string) => void,
) => Promise<{ close(): Promise<void> }>;

export interface TrpcServeOptions {
  /** 监听地址：`--host` 的解析结果，`--public` 那一档是 `0.0.0.0` */
  readonly host: string;
  /** 监听端口：`--port` 的解析结果；`0` 表示由系统挑一个（实际那一个只有 `Listening` 知道） */
  readonly port: number;
  /** 中转那一路；不给就是本机那一档（不拨号） */
  readonly relay?: RelayDial;
  /**
   * `host.shutdown` 那一条过程的实现要的进程能力：那一条只说「请把这台宿主关掉」，而收尾与
   * `process.exit` 只有宿主这个进程做得到。
   */
  readonly requestShutdown: () => void;
}

/**
 * 挂在根上的那一个服务：`app.trpc`，形状是 `{ url, port, close() }`。
 *
 * `start()` 由 `App.start()` 的最后一步叫，`close()` 由 `App.stop()` 的最后一步叫 —— 与 `upgrades`
 * 那一颗、ACP 出口那一颗是同一处两个口（`app/Modules.ts` 的 `Modules.start` 与 `Modules.close`）。
 */
export class TrpcServe {
  private listening: Listening | undefined;
  private relay: { close(): Promise<void> } | undefined;

  constructor(
    private readonly app: App,
    private readonly options: TrpcServeOptions,
  ) {}

  /** 起手连上去的那一条地址；还没起来时是 `undefined`（`--port 0` 时只有起完之后才知道实际是哪个端口） */
  get url(): string | undefined {
    return this.listening?.url;
  }

  /** 真的绑上的那一个端口；还没起来时是 `undefined` */
  get port(): number | undefined {
    return this.listening?.port;
  }

  /**
   * 起服务：本机实例先交令牌，再绑端口，然后打启动五行，最后（给了的话）拨中转。
   *
   * 次序里有两条是硬的：令牌排在绑定之前，因为写不进去就当场失败、不会先占住端口再说；五行排在绑定
   * 之后，因为第一行 `listening on ws://…` 是 `listen` 打的，而下面几行说的端口只有绑上才知道。
   */
  async start(): Promise<void> {
    const { app } = this;
    // `app.paths` 只带数据根与库/字节那几格（`AppDeps.paths` 是 `Paths`）；数据根下那几个运行期位置
    // （发现文件、本机令牌、日志目录）由 `pathsFor` 算，与别的插件取那几个位置用的是同一处
    const paths = pathsFor(app.paths.dataRoot);
    const local = this.options.host === LOOPBACK_ADDRESS;
    if (local) ensureLocalToken(new Credentials(app), paths.tokenFile);

    const listening = await listen({
      app,
      host: this.options.host,
      port: this.options.port,
      procedures: coreProcedures,
      handlers: {
        ...coreHandlers(app),
        // `host.shutdown` 的默认答复是「这台宿主不会停」（`coreProcedures.ts` 的 `hostProcedures`）：
        // 真宿主这一格盖掉它，并把「请这台进程退」那一格能力接在实现上
        "host.shutdown": () => {
          this.options.requestShutdown();
          return { accepted: true as const };
        },
      },
      discoveryFile: paths.hostFile,
      version: app.versions.host,
      dataRoot: paths.dataRoot,
    });
    this.listening = listening;

    // 启动五行（ACCEPTANCE 9.3）：第一行由 `listen` 打，下面四行在这里；凭证那一行分两档，因为对外实例
    // 不写本机令牌文件，报一条永远不出现的路径等于说假话
    app.log.warn(`version: ${app.versions.host}`);
    app.log.warn(`discovery file: ${paths.hostFile}`);
    app.log.warn(`logs: ${paths.logs}`);
    app.log.warn(
      local
        ? `credential file: ${paths.tokenFile}`
        : 'Run "agents-host token create --note <note>" to mint a credential, then hand it to the device that connects',
    );

    if (this.options.relay !== undefined) {
      this.relay = await this.options.relay(
        (socket) => listening.accept(socket),
        (line) => app.log.warn(line),
      );
    }
  }

  /**
   * 停这一个出口：先停中转那一颗（不再收新客户端），再关监听（连回拨进来的那几条一起断），最后清掉
   * 发现文件 —— 留着它，下一个进程会以为这一台还在服务，于是谁也不起。
   */
  async close(): Promise<void> {
    await this.relay?.close();
    this.relay = undefined;
    await this.listening?.close();
    this.listening = undefined;
    clearHostFile(pathsFor(this.app.paths.dataRoot).hostFile);
  }
}
