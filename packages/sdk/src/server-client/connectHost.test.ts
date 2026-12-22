import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getUntypedClient, isTRPCClientError } from "@trpc/client";
import type { TRPCWebSocketClient } from "@trpc/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { App, serviceOf } from "../app/App.js";
import { HostError } from "../app/errors.js";
import { pathsFor } from "../app/paths.js";
import { sessionWatchFrameSchema } from "../modules/session/watch.js";
import { ConfigPlugin } from "../plugins/config/index.js";
import { CredentialsPlugin } from "../plugins/credentials/index.js";
import { DefinitionsPlugin } from "../plugins/definitions/index.js";
import { MemoryBlobs } from "../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../plugins/memory-blobs/index.js";
import { MemoryStore } from "../plugins/memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../plugins/memory-store/index.js";
import { SettingsPlugin } from "../plugins/settings/index.js";
import { TrpcPlugin } from "../plugins/trpc/index.js";
import { hostProcedure, hostStream, type HostRoutes } from "../plugins/trpc/t.js";
import { connectHost } from "./hostClient.js";

const sound = {
  answer: (): unknown => ({ report: [] }),

  frames: [] as unknown[],

  holdOpen: false,
};

const probe = {
  "host.diagnostics": hostProcedure
    .input(z.object({ sessionId: z.string().min(1) }))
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
    paths: pathsFor(dir),
    versions: { host: "0.0.0-test", sdk: "test", core: "test" },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  app.routes.push(probe);
  app.use(new CredentialsPlugin());
  app.use(new TrpcPlugin({ host: "127.0.0.1", port: 0 }));
  await app.start();
  const url = app.trpc?.url;
  if (url === undefined) throw new Error("这根上没有 app.trpc：用例装的那一颗不见了");
  const { token } = serviceOf(app, "credentials").create("test");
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

    await expect(client.host.diagnostics.query({ sessionId: "s-1" })).resolves.toEqual({
      report: [REJECTION],
    });
  });

  it("令牌不对：第一次调用以 TRPCClientError 收场，码是宿主的 unauthorized", async () => {
    const { url } = await startHost();
    const { client, socket } = await connectHost(url, { token: "不是那一串" });
    track(socket);

    const error = await failureOf(client.host.initialize.query());

    expect(isTRPCClientError(error)).toBe(true);
    expect((error as { message: string }).message).toBe("宿主访问令牌无效");
    expect((error as { data: { hostCode: string } }).data.hostCode).toBe("unauthorized");
    expect((error as { data: { hostCategory: string } }).data.hostCategory).toBe("unauthorized");
  });

  it("地址上没人听：reject 一句带地址的实话，cause 是底下那一个错", async () => {
    const { token } = await startHost();
    const url = `ws://127.0.0.1:${String(await closedPort())}`;

    const error = await failureOf(connectHost(url, { token }));

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(`无法连接宿主「${url}」：`);
    expect((error as { cause?: unknown }).cause).toBeInstanceOf(Error);
  }, 15_000);

  it("入参不合法：宿主拒，落进 invalid-params / input-invalid", async () => {
    const { url, token } = await startHost();
    const { client, socket } = await connectHost(url, { token });
    track(socket);

    const error = await failureOf(
      getUntypedClient(client).query("host.diagnostics", { sessionId: 7 }),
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

    const error = await failureOf(client.host.diagnostics.query({ sessionId: "s-1" }));

    expect(isTRPCClientError(error)).toBe(true);
    expect((error as { message: string }).message).toBe(SENTENCE);
    expect((error as { data: { hostCategory: string } }).data.hostCategory).toBe("not-found");
    expect((error as { data: { hostCode: string } }).data.hostCode).toBe("session-missing");
  });

  it("订阅走 observer：推三片、按序收到三片，收完给 onComplete", async () => {
    sound.frames = [
      { kind: "removed", sessionId: "a" },
      { kind: "removed", sessionId: "b" },
      { kind: "removed", sessionId: "c" },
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
      { kind: "removed", sessionId: "a" },
      { kind: "removed", sessionId: "b" },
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

    const call = failureOf(client.host.diagnostics.query({ sessionId: "hang" }));
    await inFlight;
    await app.stop();

    const error = await call;
    expect(isTRPCClientError(error)).toBe(true);

    const startedAt = Date.now();
    await socket.close();
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });
});
