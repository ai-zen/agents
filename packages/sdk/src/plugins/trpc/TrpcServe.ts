/**
 * tRPC/ws 那个出口：这台 App 在一条 WebSocket 上说过程表里的那几条。
 *
 * 它与 ACP/stdio 那个出口并列，两颗都是这台 App 自己持有的服务而不是它的主人：`trpcServe()` 交给
 * `App.install` 的是一颗插件，插件在 `install` 里只调用 `app.provide("trpc", …)` 登记这个服务。
 *
 * 为什么这扇门由 {@link TrpcServe.listen} 打开而不是由 `start()` 打开：这台 App 上同时挂着两颗出口
 * （`app.trpc` 与 `app.acp`），而 `App.start()` 会把每个挂上的服务都叫一遍（`app/Modules.ts` 的
 * `Modules.start`）—— 若由 `start()` 绑端口，`agents-host acp` 那一趟也会顺带占一个端口、写一份发现
 * 文件。哪一扇门这一趟开，由拿到这根 App 的那一侧说了算。
 *
 * 这里做的那几件事全是「服务器要而 App 不知道」之外的：监听地址与端口在 `listen()` 那一格里给
 * （它们是命令行旗标的解析结果，`agents-host acp` 那一趟根本没有这两格），而发现文件的位置、本机令牌
 * 的位置、版本号、日志去处都从根上取（`app.paths` / `app.versions` / `app.log`）。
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

/** 开这扇门要的那几格：监听地址、端口、中转、以及「请这个进程退」那一格能力 */
export interface TrpcListenOptions {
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
 * 挂在根上的那一个服务：`app.trpc`，形状是 `{ url, port, listen(), close() }`。
 *
 * `close()` 由 `App.stop()` 的最后一步叫（`app/Modules.ts` 的 `Modules.close`）—— 与 `upgrades` 那一颗、
 * ACP 出口那一颗是同一个口。`listen()` 没有人替它叫：这扇门开不开是这一趟的事。
 */
export class TrpcServe {
  private listening: Listening | undefined;
  private relay: { close(): Promise<void> } | undefined;

  constructor(private readonly app: App) {}

  /** 起手连上去的那一条地址；还没起来时是 `undefined`（`--port 0` 时只有起完之后才知道实际是哪个端口） */
  get url(): string | undefined {
    return this.listening?.url;
  }

  /** 真的绑上的那一个端口；还没起来时是 `undefined` */
  get port(): number | undefined {
    return this.listening?.port;
  }

  /**
   * 开这扇门：本机实例先交令牌，再绑端口，然后打启动五行，最后（给了的话）拨中转。
   *
   * 次序里有两条是硬的：令牌排在绑定之前，因为写不进去就当场失败、不会先占住端口再说；五行排在绑定
   * 之后，因为第一行 `listening on ws://…` 是 `listen` 打的，而下面几行说的端口只有绑上才知道。
   *
   * 这里会出什么错：这一格已经开着时再叫一次会抛 —— 第二次绑的是同一个端口，报出来的会是「端口被
   * 占着」，看不出占着它的正是自己。
   */
  async listen(options: TrpcListenOptions): Promise<void> {
    if (this.listening !== undefined) {
      throw new Error("Cannot listen twice: this exit is already serving");
    }
    const { app } = this;
    // `app.paths` 只带数据根与库/字节那几格（`AppDeps.paths` 是 `Paths`）；数据根下那几个运行期位置
    // （发现文件、本机令牌、日志目录）由 `pathsFor` 算，与别的插件取那几个位置用的是同一处
    const paths = pathsFor(app.paths.dataRoot);
    const local = options.host === LOOPBACK_ADDRESS;
    if (local) ensureLocalToken(new Credentials(app), paths.tokenFile);

    const listening = await listen({
      app,
      host: options.host,
      port: options.port,
      procedures: coreProcedures,
      handlers: {
        ...coreHandlers(app),
        // `host.shutdown` 的默认答复是「这台宿主不会停」（`coreProcedures.ts` 的 `hostProcedures`）：
        // 真宿主这一格盖掉它，并把「请这台进程退」那一格能力接在实现上
        "host.shutdown": () => {
          options.requestShutdown();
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

    if (options.relay !== undefined) {
      this.relay = await options.relay(
        (socket) => listening.accept(socket),
        (line) => app.log.warn(line),
      );
    }
  }

  /**
   * 收这一个出口：先停中转那一颗（不再收新客户端），再关监听（连回拨进来的那几条一起断），最后清掉
   * 发现文件 —— 留着它，下一个进程会以为这一台还在服务，于是谁也不起。
   *
   * 门没开过就什么都不做：这一趟没绑端口、没有发现文件，而那份文件此时若在，它是**别人**的（同一份
   * 数据根上另一台 `serve`）。
   */
  async close(): Promise<void> {
    const relay = this.relay;
    const listening = this.listening;
    this.relay = undefined;
    this.listening = undefined;
    await relay?.close();
    if (listening === undefined) return;
    await listening.close();
    clearHostFile(pathsFor(this.app.paths.dataRoot).hostFile);
  }
}
