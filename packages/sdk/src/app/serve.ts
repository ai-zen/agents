import type { WebSocket } from "ws";

import type { ConnectionContext, HostApiRouter } from "../server/trpc.js";

export interface ServeListen {

  readonly host: string;

  readonly port: number;

  readonly router: HostApiRouter;

  contextOf(connection: {
    readonly signal: AbortSignal;

    readonly connectionParams: Readonly<Record<string, string | undefined>> | null;
  }): ConnectionContext;
}

export interface Serving {

  readonly port: number;

  close(): Promise<void>;

  accept(socket: WebSocket): void;
}

export interface Serve {
  listen(options: ServeListen): Promise<Serving>;
}
