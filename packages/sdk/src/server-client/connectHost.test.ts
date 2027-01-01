import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getUntypedClient, isTRPCClientError } from "@trpc/client";
import type { TRPCWebSocketClient } from "@trpc/client";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { z } from "zod";

import { App } from "../app/App.js";
import { HostError } from "../app/errors.js";
import { pathsFor } from "../app/paths.js";
import { sessionWatchFrameSchema } from "../plugins/session/watch.js";
import { MemoryBlobs } from "../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../plugins/memory-blobs/index.js";
import { MemoryStore } from "../plugins/memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../plugins/memory-store/index.js";
import { TrpcPlugin } from "../plugins/trpc/index.js";
import { hostProcedure, hostStream, type HostRoutes } from "../plugins/trpc/t.js";
import { HOST_HANDSHAKE_TIMEOUT_MS, HOST_KEEP_ALIVE, connectHost } from "./hostClient.js";

const sound = {
  answer: (): unknown => ({ report: [] }),

  frames: [] as unknown[],

  holdOpen: false,
};

const probe = {
  "host.diagnostics": hostProcedure
    .input(z.object({ session_id: z.string().min(1) }))
    .output(z.object({ report: z.array(z.unknown()) }))
    .query(() => sound.answer() as { report: unknown[] }),
  "session.watch": hostStream(sessionWatchFrameSchema)
    .input(z.void())
    .subscription(async function* () {
      for (const frame of sound.frames) yield frame;
      if (sound.holdOpen) await new Promise<void>(() => {});
    }),
} as const satisfies HostRoutes;

const running: { app: App; socket?: TRPCWebSocketClient; dir: string }[] = [];

const REJECTION = { name: "read_file", why: "missing-domain", domain: "fs" } as const;

afterEach(async () => {
  for (const one of running.splice(0)) {
    await one.socket?.close();
    await one.app.stop();
    await rm(one.dir, { recursive: true, force: true });
  }
});

async function startHost(): Promise<{ app: App; url: string; dir: string; token: string }> {
  const dir = await mkdtemp(join(tmpdir(), "agents-connect-host-"));
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths: pathsFor(dir),
    versions: { host: "0.0.0-test", sdk: "test", core: "test" },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  // 探针的两条要盖住内置的同名路由：各行路由表由各插件在 install 里推进 `app.routes`，
  // 后推的盖前面的，所以探针也走插件这条路——登记的插件最后装。
  app.use({
    id: "probe-routes",
    install: (at) => {
      at.routes.push(probe);
    },
  });
  app.use(new TrpcPlugin({ host: "127.0.0.1", port: 0 }));
  await app.start();
  const url = app.trpc.url;
  if (url === undefined) throw new Error("app.trpc 还没绑上端口");
  const { token } = await app.credentials.create("test");
  running.push({ app, dir });
  return { app, url, dir, token };
}

function track(socket: TRPCWebSocketClient): void {
  running.at(-1)!.socket = socket;
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  return port;
}

async function failureOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => undefined,
    (cause: unknown) => cause,
  );
}

describe("connectHost：连上去，剩下都是 tRPC 自己的", () => {
  it("连上就能调：交回的那一格与宿主实现交回的逐格相同", async () => {
    sound.answer = () => ({ report: [REJECTION] });
    const { url, token } = await startHost();
    const { client, socket } = await connectHost(url, { token });
    track(socket);

    await expect(client.host.diagnostics.query({ session_id: "s-1" })).resolves.toEqual({
      report: [REJECTION],
    });
  });

  it("令牌不对：第一次调用以 TRPCClientError 收场，码是宿主的 unauthorized", async () => {
    const { url } = await startHost();
    const { client, socket } = await connectHost(url, { token: "不是那一串" });
    track(socket);

    const error = await failureOf(client.host.initialize.query());

    expect(isTRPCClientError(error)).toBe(true);
    expect((error as { message: string }).message).toBe("invalid host access token");
    expect((error as { data: { hostCode: string } }).data.hostCode).toBe("unauthorized");
    expect((error as { data: { hostCategory: string } }).data.hostCategory).toBe("unauthorized");
  });

  it("地址上没人听：reject 一句带地址的实话，cause 是底下那一个错", async () => {
    const { token } = await startHost();
    const url = `ws://127.0.0.1:${String(await closedPort())}`;

    const error = await failureOf(connectHost(url, { token }));

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(`Cannot connect to the host "${url}": `);
    expect((error as { cause?: unknown }).cause).toBeInstanceOf(Error);
  }, 15_000);

  it("入参不合法：宿主拒，落进 invalid-params / input-invalid", async () => {
    const { url, token } = await startHost();
    const { client, socket } = await connectHost(url, { token });
    track(socket);

    const error = await failureOf(
      getUntypedClient(client).query("host.diagnostics", { session_id: 7 }),
    );

    expect(isTRPCClientError(error)).toBe(true);
    expect((error as { data: { hostCode: string } }).data.hostCode).toBe("input-invalid");
    expect((error as { data: { hostCategory: string } }).data.hostCategory).toBe("invalid-params");
  });

  it("路由表里没有的名字：not-found / procedure-missing", async () => {
    const { url, token } = await startHost();
    const { client, socket } = await connectHost(url, { token });
    track(socket);

    const error = await failureOf(getUntypedClient(client).query("session.nope", {}));

    expect(isTRPCClientError(error)).toBe(true);
    expect((error as { data: { hostCode: string } }).data.hostCode).toBe("procedure-missing");
    expect((error as { data: { hostCategory: string } }).data.hostCategory).toBe("not-found");
  });

  it("宿主抛 HostError：句子是宿主那一句，分类与码在 data 上", async () => {
    const SENTENCE = "会话「s-1」不在：它可能刚被别处关掉，该连接此后收不到更新";
    sound.answer = () => {
      throw new HostError("session-missing", SENTENCE);
    };
    const { url, token } = await startHost();
    const { client, socket } = await connectHost(url, { token });
    track(socket);

    const error = await failureOf(client.host.diagnostics.query({ session_id: "s-1" }));

    expect(isTRPCClientError(error)).toBe(true);
    expect((error as { message: string }).message).toBe(SENTENCE);
    expect((error as { data: { hostCategory: string } }).data.hostCategory).toBe("not-found");
    expect((error as { data: { hostCode: string } }).data.hostCode).toBe("session-missing");
  });

  it("订阅走 observer：推三片、按序收到三片，收完给 onComplete", async () => {
    sound.frames = [
      { kind: "removed", session_id: "a" },
      { kind: "removed", session_id: "b" },
      { kind: "removed", session_id: "c" },
    ];
    sound.holdOpen = false;
    const { url, token } = await startHost();
    const { client, socket } = await connectHost(url, { token });
    track(socket);

    const frames: unknown[] = [];
    let finished: () => void = () => {};
    const completed = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const subscription = client.session.watch.subscribe(undefined, {
      onData: (frame) => frames.push(frame),
      onComplete: () => finished(),
    });
    await completed;
    subscription.unsubscribe();

    expect(frames).toEqual(sound.frames);
  });

  it("订阅走 for await：同一段帧一片不漏", async () => {
    sound.frames = [
      { kind: "removed", session_id: "a" },
      { kind: "removed", session_id: "b" },
    ];
    sound.holdOpen = false;
    const { url, token } = await startHost();
    const { client, socket } = await connectHost(url, { token });
    track(socket);

    const frames: unknown[] = [];
    for await (const frame of client.session.watch.subscribe(undefined)) frames.push(frame);

    expect(frames).toEqual(sound.frames);
  });

  it("宿主那头没了：挂着的调用以 TRPCClientError 收场，socket.close() 在 1 秒内回来", async () => {
    let arrived: () => void = () => {};
    const inFlight = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    sound.answer = () => {
      arrived();
      return new Promise<never>(() => {});
    };
    const { app, url, token } = await startHost();
    const { client, socket } = await connectHost(url, { token });
    track(socket);

    const call = failureOf(client.host.diagnostics.query({ session_id: "hang" }));
    await inFlight;
    await app.stop();

    const error = await call;
    expect(isTRPCClientError(error)).toBe(true);

    const started_at = Date.now();
    await socket.close();
    expect(Date.now() - started_at).toBeLessThan(1_000);
  });
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitState(
  socket: TRPCWebSocketClient,
  wanted: (state: string) => boolean,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!wanted(socket.connectionState.get().state)) {
    if (Date.now() > deadline) {
      throw new Error(`等不到连接状态变成预期值（当前 ${socket.connectionState.get().state}）`);
    }
    await sleep(20);
  }
}

describe("connectHost：keepalive 容忍慢宿主", () => {
  it("默认值放宽到能容忍宿主忙一阵：不再是 5s/3s 那种一卡就断", () => {
    expect(HOST_KEEP_ALIVE.intervalMs).toBeGreaterThanOrEqual(10_000);
    expect(HOST_KEEP_ALIVE.pongTimeoutMs).toBeGreaterThanOrEqual(10_000);
    expect(HOST_HANDSHAKE_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
  });

  it("PONG 慢但在超时内连接保持；超过超时才关掉重连", async () => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve, reject) => {
      wss.once("listening", () => resolve());
      wss.once("error", reject);
    });
    const address = wss.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const url = `ws://127.0.0.1:${String(port)}`;
    let pongDelayMs = 80;
    wss.on("connection", (ws) => {
      ws.on("error", () => undefined);
      ws.on("message", (data) => {
        if (data.toString() !== "PING") return;
        const delay = pongDelayMs;
        setTimeout(() => {
          if (ws.readyState === ws.OPEN) ws.send("PONG");
        }, delay);
      });
    });

    const { socket } = await connectHost(url, {
      token: "tok",
      keepAlive: { intervalMs: 100, pongTimeoutMs: 250 },
    });
    const seen: string[] = [];
    const watch = socket.connectionState.subscribe({
      next: (state) => {
        seen.push(state.state);
      },
    });
    try {
      await sleep(450);
      expect(socket.connectionState.get().state).toBe("pending");

      pongDelayMs = 600;
      const deadline = Date.now() + 3_000;
      while (!seen.some((state) => state !== "pending")) {
        if (Date.now() > deadline) {
          throw new Error(`连接没有在 keepalive 超时后断开重连（见过：${seen.join(",")}）`);
        }
        await sleep(20);
      }
    } finally {
      watch.unsubscribe();
      await socket.close().catch(() => undefined);
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });
});
