import type { WebSocket } from "ws";

import type { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import { Credentials } from "../../modules/credential/Credentials.js";
import { ensureLocalToken } from "../../modules/credential/local.js";
import { pathsFor } from "../../host/paths.js";
import { clearHostFile } from "../../server/HostFile.js";
import { listen, type Listening } from "./listen.js";
import { hostProcedure } from "./t.js";

export const LOOPBACK_ADDRESS = "127.0.0.1";

export type RelayDial = (
  accept: (socket: WebSocket) => void,
  log: (line: string) => void,
) => Promise<{ close(): Promise<void> }>;

export interface TrpcServeOptions {
  readonly host: string;

  readonly port: number;

  readonly relay?: RelayDial;

  readonly requestShutdown: () => void;
}

export class TrpcServe {
  private listening: Listening | undefined;
  private relay: { close(): Promise<void> } | undefined;

  constructor(
    private readonly app: App,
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

  requestShutdown(): void {
    this.options.requestShutdown();
  }

  async start(): Promise<void> {
    if (this.listening !== undefined) {
      throw new Error("Cannot listen twice: this exit is already serving");
    }
    const { app, options } = this;

    const paths = pathsFor(app.paths.dataRoot);
    const local = options.host === LOOPBACK_ADDRESS;
    // 令牌先落盘再绑端口：写不进去就当场失败，不会先占住端口。
    if (local) ensureLocalToken(new Credentials(app), paths.tokenFile);

    const listening = await listen({
      app,
      host: options.host,
      port: options.port,
      discoveryFile: paths.hostFile,
      version: app.versions.host,
      dataRoot: paths.dataRoot,
    });
    this.listening = listening;
    // 第一行 listening on … 由 listen 打；下面几行要等绑完才知道端口。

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

  async close(): Promise<void> {
    const relay = this.relay;
    const listening = this.listening;
    this.relay = undefined;
    this.listening = undefined;
    await relay?.close();
    if (listening === undefined) return;
    await listening.close();
    // 门没开过时这个文件可能是别人的，不能清。
    clearHostFile(pathsFor(this.app.paths.dataRoot).hostFile);
  }
}

export function requestHostShutdown(app: App): void {
  const trpc = app.module<{ requestShutdown?: () => void }>("trpc");
  if (typeof trpc?.requestShutdown !== "function") {
    throw new HostError(
      "unsupported",
      "lifecycle-missing",
      `这台宿主跑不了「host.shutdown」：它起动时没有接生命周期端口，这里没有谁能停掉或者升级这个进程`,
      { procedure: "host.shutdown" },
    );
  }
  trpc.requestShutdown();
}
