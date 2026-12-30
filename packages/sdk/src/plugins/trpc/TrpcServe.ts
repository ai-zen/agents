import type { WebSocket } from "ws";

import type { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import { ensureLocalToken } from "../credentials/local.js";
import { clearHostFile, writeHostFile } from "../../server-client/hostFile.js";
import { wsListen } from "./ws.js";
import { createHostApiRouter, hostRoutesOf } from "./router.js";
import { hostProcedure, type ConnectionContext } from "./t.js";

export const LOOPBACK_ADDRESS = "127.0.0.1";

export type RelayDial = (
  accept: (socket: WebSocket) => void,
  log: (line: string) => void,
) => Promise<{ close(): Promise<void> }>;

export type TrpcServeDeps = Pick<
  App,
  "paths" | "log" | "translator" | "versions" | "routes" | "credentials"
>;

export interface TrpcServeOptions {
  readonly host: string;

  readonly port: number;

  readonly relay?: RelayDial;

  readonly requestShutdown?: () => void;
}

interface Listening {
  readonly url: string;
  readonly port: number;

  close(): Promise<void>;

  accept(socket: WebSocket): void;
}

export class TrpcServe {
  private listening: Listening | undefined;
  private relay: { close(): Promise<void> } | undefined;

  constructor(
    private readonly app: TrpcServeDeps,
    private readonly options: TrpcServeOptions,
  ) {}

  get url(): string | undefined {
    return this.listening?.url;
  }

  get port(): number | undefined {
    return this.listening?.port;
  }

  get procedure(): typeof hostProcedure {
    return hostProcedure;
  }

  static requestShutdown(app: App): void {
    if (!app.hasService("trpc")) throw lifecycleMissing(app);
    const shutdown = app.trpc.options.requestShutdown;
    if (shutdown === undefined) throw lifecycleMissing(app);
    shutdown();
  }

  async start(): Promise<void> {
    if (this.listening !== undefined) {
      throw new Error("cannot start listening twice: this connection outlet is already serving");
    }
    const { app, options } = this;
    const { host, port } = options;

    const local = host === LOOPBACK_ADDRESS;
    // 令牌先落盘再绑端口：写不进去就当场失败，不会先占住端口。
    if (local) await ensureLocalToken(app.credentials, app.paths.tokenFile);

    const serving = await wsListen({
      host,
      port,
      // 用户插件在 trpc 装好之后才推进 routes，路由表按连接重建。
      routerOf: () => createHostApiRouter(hostRoutesOf(app)),
      // 路由处理函数要的是整个 App（`ctx.app.<服务>`）：这一层只读上面那几格，交进来的就是 App。
      contextOf: ({ signal, connectionParams }): ConnectionContext => ({
        app: this.app as App,
        signal,
        token: tokenOf(connectionParams),
      }),
    });
    const url = `ws://${host}:${serving.port}`;

    try {
      writeHostFile(app.paths.hostFile, {
        pid: process.pid,
        url,
        version: app.versions.host,
        dataRoot: app.paths.dataRoot,
        started_at: new Date().toISOString(),
      });
    } catch (cause) {
      await serving.close();
      throw cause;
    }

    const listening: Listening = {
      url,
      port: serving.port,
      close: serving.close,
      accept: serving.accept,
    };
    this.listening = listening;

    const t = app.translator.t;
    app.log.info(t("正在监听 {url}", { url }));
    // 下面几行要等绑完才知道端口。
    app.log.info(t("版本：{version}", { version: app.versions.host }));
    app.log.info(t("发现文件：{file}", { file: app.paths.hostFile }));
    app.log.info(t("日志目录：{dir}", { dir: app.paths.logs }));
    app.log.info(
      local
        ? t("令牌文件：{file}", { file: app.paths.tokenFile })
        : t("用「agents-host token create --note <说明>」生成一份令牌，再把它交给要连接的设备"),
    );

    if (options.relay !== undefined) {
      this.relay = await options.relay(
        (socket) => listening.accept(socket),
        (line) => app.log.warn(line),
      );
    }
  }

  async close(): Promise<void> {
    const relay = this.relay;
    const listening = this.listening;
    this.relay = undefined;
    this.listening = undefined;
    await relay?.close();
    if (listening === undefined) return;
    await listening.close();
    // 门没开过时这个文件可能是别人的，不能清。
    clearHostFile(this.app.paths.hostFile);
  }
}

function lifecycleMissing(app: Pick<App, "translator">): HostError {
  return new HostError(
    "lifecycle-missing",
    app.translator.t(
      "该宿主不支持「host.shutdown」：启动时未接入生命周期端口，无法停止或升级该进程",
    ),
    { procedure: "host.shutdown" },
  );
}

function tokenOf(params: Readonly<Record<string, string | undefined>> | null): string | null {
  const token = params?.["token"];
  return typeof token === "string" ? token : null;
}
