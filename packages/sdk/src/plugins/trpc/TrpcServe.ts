import type { WebSocket } from "ws";

import type { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import { Credentials } from "../../modules/credential/Credentials.js";
import { ensureLocalToken } from "../../modules/credential/local.js";
import { clearHostFile, writeHostFile } from "../../server/HostFile.js";
import { wsServe } from "../../server/ws.js";
import { createHostApiRouter, hostRoutesOf } from "./router.js";
import { hostProcedure, type ConnectionContext } from "./t.js";

export const LOOPBACK_ADDRESS = "127.0.0.1";

export type RelayDial = (
  accept: (socket: WebSocket) => void,
  log: (line: string) => void,
) => Promise<{ close(): Promise<void> }>;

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
    const shutdown = this.options.requestShutdown;
    if (shutdown === undefined) throw lifecycleMissing();
    shutdown();
  }

  async start(): Promise<void> {
    if (this.listening !== undefined) {
      throw new Error("Cannot listen twice: this exit is already serving");
    }
    const { app, options } = this;
    const { host, port } = options;

    const local = host === LOOPBACK_ADDRESS;
    // 令牌先落盘再绑端口：写不进去就当场失败，不会先占住端口。
    if (local) ensureLocalToken(new Credentials(app), app.paths.tokenFile);

    const router = createHostApiRouter(hostRoutesOf(app));
    const serving = await wsServe().listen({
      host,
      port,
      router,
      contextOf: ({ signal, connectionParams }): ConnectionContext => ({
        app,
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
        startedAt: new Date().toISOString(),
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

    app.log.warn(`listening on ${url}`);
    // 下面几行要等绑完才知道端口。
    app.log.warn(`version: ${app.versions.host}`);
    app.log.warn(`discovery file: ${app.paths.hostFile}`);
    app.log.warn(`logs: ${app.paths.logs}`);
    app.log.warn(
      local
        ? `credential file: ${app.paths.tokenFile}`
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
    clearHostFile(this.app.paths.hostFile);
  }
}

export function requestHostShutdown(app: App): void {
  const trpc = app.trpc;
  if (trpc === undefined) throw lifecycleMissing();
  trpc.requestShutdown();
}

function lifecycleMissing(): HostError {
  return new HostError(
    "unsupported",
    "lifecycle-missing",
    `该宿主不支持「host.shutdown」：启动时未接入生命周期端口，无法停止或升级该进程`,
    { procedure: "host.shutdown" },
  );
}

function tokenOf(params: Readonly<Record<string, string | undefined>> | null): string | null {
  const token = params?.["token"];
  return typeof token === "string" ? token : null;
}
