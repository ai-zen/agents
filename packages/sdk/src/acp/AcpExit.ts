import { ndJsonStream } from "@agentclientprotocol/sdk/experimental/v2";

import type { App } from "../app/App.js";
import type { Plugin } from "../app/Plugin.js";
import { assetBytesOf, uploadAsset } from "../modules/asset/upload.js";
import { HostError } from "../link/hostError.js";
import { listModels } from "../modules/models/catalog.js";
import { AcpAgent } from "./agent.js";
import { Remote } from "./Remote.js";
import type { AcpServices } from "./services.js";

export interface AcpStdio {

  readonly write: (chunk: Uint8Array) => Promise<void>;

  readonly read: ReadableStream<Uint8Array>;
}

export interface AcpConnection {
  readonly closed: Promise<void>;

  close(): Promise<void>;
}

export class AcpExit {
  private readonly connections = new Set<Connection>();

  private readonly remote = new Map<string, Remote>();
  private closed = false;

  constructor(private readonly app: App) {}

  attach(io: AcpStdio): AcpConnection {
    return this.connect(io);
  }

  openRemote(connectionId: string): Remote {
    if (this.remote.has(connectionId)) {
      throw new HostError(
        "invalid-params",
        "acp-connection-taken",
        `这台 App 上已经有一条 ACP 连接叫「${connectionId}」：换一串 id 再连`,
      );
    }
    const remote = new Remote((io) => this.connect(io));
    this.remote.set(connectionId, remote);

    const forget = (): void => {
      this.remote.delete(connectionId);
    };
    void remote.closed.then(forget, forget);
    return remote;
  }

  deliverRemote(connectionId: string, frame: string): void {
    const remote = this.remote.get(connectionId);
    if (remote === undefined) {
      throw new HostError(
        "not-found",
        "acp-connection-missing",
        `这台 App 上没有叫「${connectionId}」的 ACP 连接：那一条已经收场，或者 acp.attach 还没挂上来`,
      );
    }
    remote.deliver(frame);
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.connections].map((one) => one.close()));
  }

  private connect(io: AcpStdio): Connection {
    if (this.closed) {
      throw new Error("Cannot attach an ACP connection: this exit is already closed with the app");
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

  constructor(app: App, io: AcpStdio) {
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

function servicesOf(app: App): AcpServices {
  return {
    versions: app.versions,
    sessions: app.sessions,
    workspaces: app.workspaces,
    assets: {
      upload: (input) => uploadAsset(app, input),
      bytesOf: (assetId) => assetBytesOf(app, assetId),
    },
    forms: app.forms,
    textModels: () => listModels(app),
  };
}

export function acpExit(): Plugin {
  return {
    id: "acp",
    install(app: App): void {
      app.provide("acp", () => new AcpExit(app));

    },
  };
}
