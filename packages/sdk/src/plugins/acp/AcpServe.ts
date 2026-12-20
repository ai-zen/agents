import { ndJsonStream } from "@agentclientprotocol/sdk/experimental/v2";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { assetBytesOf, uploadAsset } from "../../modules/asset/upload.js";
import { HostError } from "../../app/errors.js";
import { listModels } from "../../modules/models/catalog.js";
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

export class AcpServe {
  private readonly connections = new Set<Connection>();

  private readonly remote = new Map<string, Remote>();
  private closed = false;

  constructor(private readonly app: App) {}

  static of(app: Pick<App, "module">): AcpServe {
    const service = app.module<AcpServe>("acp");
    if (service === undefined) {
      throw new HostError(
        "unsupported",
        "acp-missing",
        "该 App 上没有 ACP 服务（app.acp）：需安装 acpServe() 插件后才能使用 ACP",
      );
    }
    return service;
  }

  attach(io: AcpStdio): AcpConnection {
    return this.connect(io);
  }

  openRemote(connectionId: string): Remote {
    if (this.remote.has(connectionId)) {
      throw new HostError(
        "invalid-params",
        "acp-connection-taken",
        `该 App 上已存在名为「${connectionId}」的 ACP 连接：请更换连接 id 后重试`,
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
        `该 App 上没有名为「${connectionId}」的 ACP 连接：该连接可能已结束，或 acp.attach 尚未加载`,
      );
    }
    remote.deliver(frame);
  }

  remoteFrames(connectionId: string, signal?: AbortSignal): AsyncIterable<{ frame: string }> {
    const remote = this.openRemote(connectionId);
    signal?.addEventListener(
      "abort",
      () => {
        void remote.close();
      },
      { once: true },
    );
    return framesOf(remote);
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

export function acpServe(): Plugin {
  return {
    id: "acp",
    install(app: App): void {
      app.provide("acp", () => new AcpServe(app));
    },
  };
}

async function* framesOf(remote: Remote): AsyncIterable<{ frame: string }> {
  for await (const frame of remote.frames()) yield { frame };
}
