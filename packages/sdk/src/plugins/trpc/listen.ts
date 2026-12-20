import type { WebSocket } from "ws";

import type { App } from "../../app/App.js";
import { writeHostFile } from "../../server/HostFile.js";
import { createHostApiRouter, hostRoutesOf, type HostApiRouter } from "./router.js";
import type { ConnectionContext } from "./t.js";

export interface ListenOptions {
  readonly app: App;

  readonly host: string;

  readonly port: number;

  readonly discoveryFile: string;

  readonly version: string;
  readonly dataRoot: string;
}

export interface Listening {
  readonly url: string;
  readonly port: number;

  readonly router: HostApiRouter;

  close(): Promise<void>;

  accept(socket: WebSocket): void;
}

export async function listen(options: ListenOptions): Promise<Listening> {
  const { app, host, port } = options;

  const router = createHostApiRouter(hostRoutesOf(app));

  const serve = app.serve;
  if (serve === undefined) {
    throw new Error(
      "起不了服务：这个根上没有 serve 那个字段（`AppDeps.serve`）。装配方交 ws 那一份实现（`wsServe()`），或者自己写一份",
    );
  }
  const serving = await serve.listen({
    host,
    port,
    router,
    contextOf: ({ signal, connectionParams }): ConnectionContext => ({
      app,
      signal,
      token: tokenOf(connectionParams),
    }),
  });
  const actualPort = serving.port;

  const url = `ws://${host}:${actualPort}`;

  try {
    writeHostFile(options.discoveryFile, {
      pid: process.pid,
      url,
      version: options.version,
      dataRoot: options.dataRoot,
      startedAt: new Date().toISOString(),
    });
  } catch (cause) {
    await serving.close();
    throw cause;
  }

  app.log.warn(`listening on ${url}`);

  return {
    url,
    port: actualPort,
    router,
    close: serving.close,
    accept: serving.accept,
  };
}

function tokenOf(params: Readonly<Record<string, string | undefined>> | null): string | null {
  const token = params?.["token"];
  return typeof token === "string" ? token : null;
}
