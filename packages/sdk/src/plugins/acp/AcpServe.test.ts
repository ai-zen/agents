import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type Stream,
} from "@agentclientprotocol/sdk/experimental/v2";
import { afterEach, describe, expect, it } from "vitest";

import { testbed, type McpTestbed } from "../../../test/bed.js";
import type { App } from "../../app/App.js";

import { AcpServe, acpServe } from "./AcpServe.js";

const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

interface Pipe {
  readonly read: ReadableStream<Uint8Array>;
  push(chunk: Uint8Array): void;
  end(): void;
}

function pipe(): Pipe {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let ended = false;
  const read = new ReadableStream<Uint8Array>({
    start(one) {
      controller = one;
    },
  });
  return {
    read,
    push: (chunk) => {
      if (!ended) controller?.enqueue(chunk);
    },
    end: () => {
      ended = true;
      controller?.close();
    },
  };
}

interface Attached {
  readonly spoke: ClientConnection;

  peerClosed(): void;

  readonly closed: Promise<void>;
}

function attach(app: App, name: string): Attached {
  const exit = app.module<AcpServe>("acp");
  if (exit === undefined) throw new Error("这根根上没有 app.acp：用例装的那一颗不见了");

  const toExit = pipe();
  const toClient = pipe();
  const connection = exit.attach({
    write: async (chunk) => {
      toClient.push(chunk);
    },
    read: toExit.read,
  });
  const stream: Stream = ndJsonStream(
    new WritableStream<Uint8Array>({
      write: (chunk) => {
        toExit.push(chunk);
      },
    }),
    toClient.read,
  );
  return {
    spoke: client({ name }).connect(stream),
    peerClosed: () => toExit.end(),
    closed: connection.closed,
  };
}

async function hello(one: Attached, name: string, host: string): Promise<void> {
  const answer = await one.spoke.agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    info: { name, version: "0.0.0" },
  });
  expect(answer.info.version).toBe(host);
}

async function started(): Promise<{ app: App; bed: McpTestbed }> {
  const bed = await testbed("agents-acp-exit-");
  beds.push(bed);
  bed.app.install(acpServe());
  await bed.app.start();
  return { app: bed.app, bed };
}

describe("app.acp：一根 App 上的几条 stdio 连接", () => {
  it("两条连接各自答自己的，关掉一条不影响另一条", async () => {
    const { app } = await started();

    const one = attach(app, "acp-one");
    const two = attach(app, "acp-two");
    await hello(one, "acp-one", app.versions.host);
    await hello(two, "acp-two", app.versions.host);

    one.peerClosed();
    await one.closed;

    expect((await two.spoke.agent.request(methods.agent.session.list, {})).sessions).toEqual([]);
    await new Promise((done) => setTimeout(done, 50));
    expect((await two.spoke.agent.request(methods.agent.session.list, {})).sessions).toEqual([]);
  });

  it("`App.stop()` 把还开着的那一条拆掉（不等在一个永远不来的 promise 上）", async () => {
    const { app } = await started();

    const only = attach(app, "acp-only");
    await hello(only, "acp-only", app.versions.host);

    await app.stop();
    await only.closed;
  });

  it("收尾之后再接一条会抛（那一刻之后起的连接没人收）", async () => {
    const { app } = await started();
    await app.stop();

    expect(() => attach(app, "acp-late")).toThrow(
      "Cannot attach an ACP connection: this exit is already closed with the app",
    );
  });
});

describe("app.acp 的线上口子（acp.attach / acp.frame 那两条过程开的那一道）", () => {
  it("一帧进、一帧出；认不出的 id 是 not-found，同一串 id 开两次是 invalid-params", async () => {
    const { app } = await started();
    const exit = app.module<AcpServe>("acp");
    if (exit === undefined) throw new Error("这根根上没有 app.acp：用例装的那一颗不见了");

    const remote = exit.openRemote("tunnel-one");
    remote.deliver(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          info: { name: "acp-tunnel", version: "0.0.0" },
        },
      }),
    );
    const answer = await firstFrame(remote.frames());

    expect(answer).toContain('"id":1');
    expect(answer).toContain(app.versions.host);

    expect(() => exit.openRemote("tunnel-one")).toThrow(/已经有一条 ACP 连接叫/);
    expect(() => exit.deliverRemote("tunnel-none", "{}")).toThrow(
      /没有叫「tunnel-none」的 ACP 连接/,
    );

    await app.stop();
    await remote.closed;
  });
});

async function firstFrame(frames: AsyncIterable<string>): Promise<string> {
  for await (const frame of frames) return frame;
  throw new Error("这条连接上一帧都没有就收场了");
}
