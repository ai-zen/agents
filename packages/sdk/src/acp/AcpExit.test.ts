/**
 * ACP 出口（`AcpExit.ts`）：**一根 App 上挂着几条 stdio 连接**，一条收场只拆它自己。
 *
 * 为什么这份用例盯的是「几条」而不是「一条」：这一颗出口是这台 App 自己持有的，世界上只许有一台 App
 * 开着这一份数据根（`app/AppLock.ts`），所以两个编辑器接进同一份数据根时只能是**同一台 App 上的两条
 * `attach`** —— 它们共享同一份过程表（`hostDispatchOf(app)`）与同一批活物，各自那一套 `AcpAgent` 互不
 * 相干。三条：两条各自答自己的 `initialize`；关掉一条的 stdin，另一条照旧答话；`App.stop()` 把还开着
 * 的那一条拆掉（不等在一个永远不来的 promise 上）。
 *
 * 台面：真 `App`（`testbed()`，内存库、不绑端口）＋ 真 `acpExit()` ＋ 一对内存流（不掉一次真 spawn），
 * 客户端那一侧走官方 SDK 的 `client()` 绑定。
 */
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type Stream,
} from "@agentclientprotocol/sdk/experimental/v2";
import { afterEach, describe, expect, it } from "vitest";

import { testbed, type McpTestbed } from "../../test/bed.js";
import type { App } from "../app/App.js";

import { AcpExit, acpExit } from "./AcpExit.js";

/** 这一份用例起过的台面：`afterEach` 删数据根 */
const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

/** 一条内存管道：`push` 进一片，对端在 `read` 那一头读得到；`end` 就是「对端关了 stdin」 */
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

/** 一根 App 上的一条 ACP 连接：客户端那一侧的真连接，外加「对端关 stdin」与出口那一格 `closed` */
interface Attached {
  readonly spoke: ClientConnection;
  /** 编辑器那一侧关了 stdin（这一条连接收场） */
  peerClosed(): void;
  /** 出口这一侧交回的那一句：这条连接收场时解开 */
  readonly closed: Promise<void>;
}

function attach(app: App, name: string): Attached {
  const exit = app.module<AcpExit>("acp");
  if (exit === undefined) throw new Error("这根根上没有 app.acp：用例装的那一颗不见了");

  // 出口读这一头、写另一头；客户端那一侧反着接同一对管道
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

/** 打完 `initialize`：这一条连接真的在说话（回的是这一台 App 报的那几个版本号） */
async function hello(one: Attached, name: string, host: string): Promise<void> {
  const answer = await one.spoke.agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    info: { name, version: "0.0.0" },
  });
  expect(answer.info.version).toBe(host);
}

/** 一台装好 ACP 出口、已经 `start()` 的真 App：门是 `attach` 开的，走的是真过程表 */
async function started(): Promise<{ app: App; bed: McpTestbed }> {
  const bed = await testbed("agents-acp-exit-");
  beds.push(bed);
  bed.app.install(acpExit());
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

    // 编辑器把第一条关了：它自己收场，出口那一格那一句解开
    one.peerClosed();
    await one.closed;

    // 第二条照旧说话：它的 `AcpAgent`、它的流、这台 App 都还在。那之后又答一条，
    // 两次之间隔着第一条的收场
    expect((await two.spoke.agent.request(methods.agent.session.list, {})).sessions).toEqual([]);
    await new Promise((done) => setTimeout(done, 50));
    expect((await two.spoke.agent.request(methods.agent.session.list, {})).sessions).toEqual([]);
  });

  it("`App.stop()` 把还开着的那一条拆掉（不等在一个永远不来的 promise 上）", async () => {
    const { app } = await started();

    const only = attach(app, "acp-only");
    await hello(only, "acp-only", app.versions.host);

    // 对端没关 stdin：收尾那一趟要自己把这条拆掉，否则这一句永远解不开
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
    const exit = app.module<AcpExit>("acp");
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
    // 回来的就是 ACP 那一帧：`id` 对得上，版本号取自这台 App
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

/** 那一条连接上的第一帧（拿到就收手：后面还有没有、什么时候来，这一条用例不问） */
async function firstFrame(frames: AsyncIterable<string>): Promise<string> {
  for await (const frame of frames) return frame;
  throw new Error("这一条连接上一帧都没有就收场了");
}
