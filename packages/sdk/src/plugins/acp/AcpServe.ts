import { ndJsonStream } from "@agentclientprotocol/sdk/experimental/v2";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { HostError } from "../../app/errors.js";
import { listModels } from "../models/catalog.js";
import { AcpAgent } from "./agent.js";
import { acpRoutes } from "./controller.js";
import { Remote } from "./Remote.js";
import type { AcpServices } from "./services.js";

export type AcpServeDeps = Pick<
  App,
  | "versions"
  | "sessions"
  | "workspaces"
  | "assets"
  | "forms"
  | "models"
  | "store"
  | "seed"
  | "translator"
  | "log"
>;

export interface AcpStdio {
  readonly write: (chunk: Uint8Array) => Promise<void>;

  readonly read: ReadableStream<Uint8Array>;
}

export interface AcpConnection {
  readonly closed: Promise<void>;

  close(): Promise<void>;
}

export class AcpServe {
  private readonly connections = new Set<Connection>();

  private readonly remote = new Map<string, Remote>();
  private closed = false;

  constructor(private readonly app: AcpServeDeps) {}

  attach(io: AcpStdio): AcpConnection {
    return this.connect(io);
  }

  openRemote(connection_id: string): Remote {
    if (this.remote.has(connection_id)) {
      throw new HostError(
        "acp-connection-taken",
        this.app.translator.t(
          'An ACP connection named "{connection_id}" already exists on this App: pick another connection id and try again',
          { connection_id },
        ),
      );
    }
    const remote = new Remote((io) => this.connect(io));
    this.remote.set(connection_id, remote);

    const forget = (): void => {
      this.remote.delete(connection_id);
    };
    void remote.closed.then(forget, forget);
    return remote;
  }

  deliverRemote(connection_id: string, frame: string): void {
    const remote = this.remote.get(connection_id);
    if (remote === undefined) {
      throw new HostError(
        "acp-connection-missing",
        this.app.translator.t(
          'This App has no ACP connection named "{connection_id}": the connection may have ended, or acp.attach has not been loaded yet',
          { connection_id },
        ),
      );
    }
    remote.deliver(frame);
  }

  remoteFrames(connection_id: string, signal?: AbortSignal): AsyncIterable<{ frame: string }> {
    if (signal?.aborted === true) return (async function* () {})();

    const remote = this.openRemote(connection_id);
    const close = (): void => {
      void remote.close();
    };
    signal?.addEventListener("abort", close, { once: true });
    return (async function* () {
      try {
        for await (const frame of remote.frames()) yield { frame };
      } finally {
        signal?.removeEventListener("abort", close);
      }
    })();
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.connections].map((one) => one.close()));
  }

  private connect(io: AcpStdio): Connection {
    if (this.closed) {
      throw new Error(
        "cannot mount an ACP connection: this connection outlet was closed with the App",
      );
    }
    const connection = new Connection(this.app, io);
    this.connections.add(connection);

    const forget = (): void => {
      this.connections.delete(connection);
    };
    void connection.closed.then(forget, forget);
    return connection;
  }
}

class Connection implements AcpConnection {
  readonly closed: Promise<void>;
  private readonly agent: AcpAgent;

  constructor(app: AcpServeDeps, io: AcpStdio) {
    this.agent = new AcpAgent(servicesOf(app));
    const stream = ndJsonStream(
      new WritableStream<Uint8Array>({
        write: (chunk) => io.write(chunk),
      }),
      io.read,
    );
    this.closed = this.agent.serve(stream);
  }

  async close(): Promise<void> {
    this.agent.shutdown();
    await this.closed.catch(() => undefined);
  }
}

function servicesOf(app: AcpServeDeps): AcpServices {
  return {
    versions: app.versions,
    sessions: app.sessions,
    workspaces: app.workspaces,
    assets: {
      upload: (input) => app.assets.upload(input),
      bytesOf: (asset_id) => app.assets.base64Of(asset_id),
    },
    forms: app.forms,
    text_models: () => listModels(app),
    translator: app.translator.t,
    log: app.log,
  };
}

export class AcpPlugin implements Plugin {
  readonly id = "acp";

  install(app: App): void {
    app.acp = new AcpServe(app);

    app.routes.push(acpRoutes);
  }

  async uninstall(app: App): Promise<void> {
    await app.acp.close();
  }
}
