import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { App } from "../app/App.js";
import { systemClock } from "../app/ports.js";
import { Credentials } from "../modules/credential/Credentials.js";
import { hostProcedures } from "../link/tables.js";
import { sessionProcedures } from "../modules/session/procedures.js";
import type { ProcedureTable } from "../link/Procedures.js";
import type { Handler, Listening } from "../server/trpc.js";
import { listen } from "../server/trpc.js";
import { Routes } from "../app/Routes.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { wsServe } from "../server/ws.js";
import { HostError } from "../link/hostError.js";
import type { ConnectedHostApi } from "./connectHostApi.js";
import { connectHostApi } from "./connectHostApi.js";
import { isClientError } from "./errors.js";
import type { HostClientOptions } from "./hostClient.js";

const sound = {

  answer: (): unknown => ({ report: [] }),

  frames: [] as unknown[],

  holdOpen: false,
};

const procedures: ProcedureTable = {
  "host.diagnostics": hostProcedures["host.diagnostics"],
  "session.watch": sessionProcedures["session.watch"],
};

const handlers: Record<string, Handler> = {
  "host.diagnostics": () => sound.answer(),
  "session.watch": async function* (): AsyncGenerator<unknown> {
    for (const frame of sound.frames) yield frame;

    if (sound.holdOpen) await new Promise<void>(() => {});
  },
};

const running: {
  listening?: Listening;
  client?: ConnectedHostApi;
  dir?: string;
}[] = [];

const GONE_AFTER_MS = 300;

const REJECTION = { name: "read_file", why: "missing-domain", domain: "fs" } as const;

afterEach(async () => {
  for (const one of running.splice(0)) {
    await one.client?.close();
    await one.listening?.close();
    if (one.dir !== undefined) await rm(one.dir, { recursive: true, force: true });
  }
});

async function startHost(): Promise<{ listening: Listening; dir: string; token: string }> {
  const dir = await mkdtemp(join(tmpdir(), "agents-connect-host-"));

  const credentials = new Credentials({ store: new MemoryStore(), clock: systemClock });
  const { token } = credentials.create("test");
  const listening = await listen({

    app: {
      routes: new Routes(),
      serve: wsServe(),
      credentials,
      log: { warn: () => undefined, error: () => undefined },
    } as unknown as App,
    host: "127.0.0.1",
    port: 0,
    procedures: [procedures],
    handlers,
    discoveryFile: join(dir, "host.json"),
    version: "0.0.0-test",
    dataRoot: dir,
  });
  running.push({ listening, dir });
  return { listening, dir, token };
}

async function connect(
  listening: Listening,
  options: HostClientOptions,
): Promise<ConnectedHostApi> {
  const client = await connectHostApi(listening.url, options);
  running.at(-1)!.client = client;
  return client;
}

describe("客户端那条路", () => {
  it("连上就能调：调用口交回的那一格与宿主实现交回的逐格相同", async () => {
    sound.answer = () => ({ report: [REJECTION] });
    const { listening, token } = await startHost();
    const host = await connect(listening, { token });

    await expect(host.api["host.diagnostics"].query({ sessionId: "s-1" })).resolves.toEqual({
      report: [REJECTION],
    });
    expect(host.url).toBe(listening.url);
  });

  it("订阅：宿主推三片，客户端按序收到三片", async () => {
    sound.frames = [
      { kind: "removed", sessionId: "a" },
      { kind: "removed", sessionId: "b" },
      { kind: "removed", sessionId: "c" },
    ];
    sound.holdOpen = false;
    const { listening, token } = await startHost();
    const host = await connect(listening, { token });

    const frames: unknown[] = [];
    let resolveEnd: (end: unknown) => void = () => {};
    const ended = new Promise<unknown>((resolve) => {
      resolveEnd = resolve;
    });
    const stream = await host.api["session.watch"].subscribe(
      {},
      (frame) => frames.push(frame),
      (end) => resolveEnd(end),
    );
    await stream.settled;

    expect(await ended).toEqual({ kind: "completed" });
    expect(frames).toEqual(sound.frames);
  });

  it("宿主失败过线：分类、码与句子都是宿主那一份，客户端不重渲染", async () => {
    const SENTENCE = "会话「s-1」不在：它可能刚被别处关掉，这一段此后收不到更新";
    sound.answer = () => {
      throw new HostError("not-found", "session-missing", SENTENCE);
    };
    const { listening, token } = await startHost();
    const host = await connect(listening, { token });

    const error = await host.api["host.diagnostics"].query({ sessionId: "s-1" }).then(
      () => undefined,
      (cause: unknown) => cause,
    );

    expect(isClientError(error)).toBe(true);
    expect((error as { category: string }).category).toBe("not-found");
    expect((error as { code: string }).code).toBe("session-missing");
    expect((error as { message: string }).message).toBe(SENTENCE);
  });

  it("收工：在飞的那一条按 connection_lost 结束，close() 自己在 1 秒内返回", async () => {

    let arrived: () => void = () => {};
    const inFlight = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    sound.answer = () => {
      arrived();
      return new Promise<never>(() => {});
    };
    const { listening, token } = await startHost();
    const host = await connect(listening, { token });

    const call = host.api["host.diagnostics"].query({ sessionId: "hang" }).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    await inFlight;

    const startedAt = Date.now();
    await host.close();
    const closeMs = Date.now() - startedAt;

    const error = await call;
    expect(isClientError(error)).toBe(true);
    expect((error as { code: string }).code).toBe("connection_lost");

    expect(closeMs).toBeLessThan(1_000);
  });

  it("宿主那头断了：挂着的订阅以 lost 收场，此后调用按 connection_lost 失败", async () => {
    sound.frames = [];
    sound.holdOpen = true;
    const { listening, token } = await startHost();
    const host = await connect(listening, { token, goneAfterMs: GONE_AFTER_MS });

    let resolveEnd: (end: unknown) => void = () => {};
    const ended = new Promise<unknown>((resolve) => {
      resolveEnd = resolve;
    });
    const stream = await host.api["session.watch"].subscribe(
      {},
      () => undefined,
      (end) => resolveEnd(end),
    );
    await stream.settled;
    const droppedAt = Date.now();
    await listening.close();

    const end = (await ended) as { kind: string; cause: unknown };
    expect(Date.now() - droppedAt).toBeLessThan(GONE_AFTER_MS + 2_000);
    expect(end.kind).toBe("lost");
    expect(isClientError(end.cause)).toBe(true);
    expect((end.cause as { code: string }).code).toBe("connection_lost");

    expect((end.cause as { cause?: { waitedMs?: number } }).cause?.waitedMs).toBe(GONE_AFTER_MS);

    const error = await host.api["host.diagnostics"].query({ sessionId: "s-1" }).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(isClientError(error)).toBe(true);
    expect((error as { code: string }).code).toBe("connection_lost");
  }, 15_000);

  it("断线那一刻写下的就是注入的那一格钟，真时间一格都进不去", async () => {
    sound.frames = [];
    sound.holdOpen = true;

    const FIXED = 1_700_000_000_000;
    const { listening, token } = await startHost();
    const host = await connect(listening, { token, goneAfterMs: GONE_AFTER_MS, now: () => FIXED });

    expect(host.connection.lostAt).toBeUndefined();

    let resolveEnd: (end: unknown) => void = () => {};
    const ended = new Promise<unknown>((resolve) => {
      resolveEnd = resolve;
    });
    const stream = await host.api["session.watch"].subscribe(
      {},
      () => undefined,
      (end) => resolveEnd(end),
    );
    await stream.settled;
    await listening.close();

    expect(((await ended) as { kind: string }).kind).toBe("lost");
    expect(host.connection.lostAt).toBe(FIXED);
  }, 15_000);
});
