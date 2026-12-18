/**
 * 客户端那条路（`connectHostApi`）：一条真 ws、一台真宿主，中间没有假传输。
 *
 * 为什么非得是真 ws：这一层要接住的那几件事，假传输一件都演不出来 —— 失败是**过线**之后才变成
 * `HostError` 那一帧的（`server/trpc.ts` 的 `errorFormatter`）、判死是连接真的断了之后按时间判的、
 * `close()` 挂不挂住取决于 `@trpc/client` 那个「不丢答复」的收工（`dev-docs/ledger/LESSONS.md`
 * 第 3、4 处）。用一台假传输就能全绿，而那正是这一层最该被钉住的地方。
 *
 * 宿主那一侧的来料（`sound`）是这一份的开关：每条用例自己摆「这一条 query 怎么答」「这一条订阅推几片、
 * 推完挂着还是收场」。过程表只有两条，且是从 `coreProcedures` 上摘下来的那两条 —— 客户端那一侧的
 * 调用口是按核心表派生的（`hostApiOf`），自造名字的话客户端叫不出它。
 *
 * 端口一律 `0`（系统挑一个），收尾一律 `close()`：宿主与连接都不许把事件循环留住。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { App } from "../app/App.js";
import { systemClock } from "../app/ports.js";
import { Credentials } from "../modules/credential/Credentials.js";
import { coreProcedures } from "../link/coreProcedures.js";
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

/**
 * 宿主那两条过程此刻各自怎么答。每条用例自己换 —— 用例要看的是「怎么过线、失败怎么回来」，
 * 不是业务。
 */
const sound = {
  /** 那一条 query：交回一个值、抛一句 `HostError`、或者干脆不回（返回一个永不落地的 promise） */
  answer: (): unknown => ({ report: [] }),
  /** 订阅那一条推哪几片 */
  frames: [] as unknown[],
  /** 推完之后挂在原地不收场：宿主那头断掉时才看得出 `lost` */
  holdOpen: false,
};

/**
 * 最小的过程表：两条，都是核心表上摘下来的原样一条（名字、入参、出参都不动）。
 * `host.diagnostics` 是一条 query，出参只有一格数组，装得下用例要的那一份；
 * `session.watch` 是一条订阅，每一片是一个可判别的联合，三片各写一个 `removed` 就够验「按序收到」。
 */
const procedures: ProcedureTable = {
  "host.diagnostics": coreProcedures["host.diagnostics"],
  "session.watch": coreProcedures["session.watch"],
};

/** 两条过程的实现：全照 `sound` 说话 */
const handlers: Record<string, Handler> = {
  "host.diagnostics": () => sound.answer(),
  "session.watch": async function* (): AsyncGenerator<unknown> {
    for (const frame of sound.frames) yield frame;
    // 挂着：这一条流要等宿主那头断了才收场（用例五要看的就是那一下）
    if (sound.holdOpen) await new Promise<void>(() => {});
  },
};

/**
 * 这一份起过的宿主与连过的客户端：`afterEach` 逐个收干净，顺序是先客户端后宿主
 */
const running: {
  listening?: Listening;
  client?: ConnectedHostApi;
  dir?: string;
}[] = [];

/**
 * 「断多久算宿主没了」那个上界：用例注入一个短值（`hostClient.ts` 的缺省是五秒）。
 *
 * 换掉的是那个界，不是判据：判死仍然是「断满这么久」，只是「这么久」由调用方给。
 */
const GONE_AFTER_MS = 300;

/**
 * `host.diagnostics` 出参里那一格：装配时某个候选没被装上的理由（三格都是必填）。
 * 值随便挑一个真的，但它要在客户端那边逐格回来 —— 用例一看的就是这个。
 */
const REJECTION = { name: "read_file", why: "missing-domain", domain: "fs" } as const;

afterEach(async () => {
  for (const one of running.splice(0)) {
    await one.client?.close();
    await one.listening?.close();
    if (one.dir !== undefined) await rm(one.dir, { recursive: true, force: true });
  }
});

/** 起一台真宿主，交回它今天该听的那个地址（端口由系统挑）与它认得的那一串令牌 */
async function startHost(): Promise<{ listening: Listening; dir: string; token: string }> {
  const dir = await mkdtemp(join(tmpdir(), "agents-connect-host-"));
  /** 凭证域：这一版每一条连接上的每一次调用都要过那道闸，而闸问的就是它 */
  const credentials = new Credentials({ store: new MemoryStore(), clock: systemClock });
  const { token } = credentials.create("test");
  const listening = await listen({
    // 这两条过程的实现一格根都不用：用例要看的是过线那一趟，不是业务（与 `server/trpc.test.ts` 同一个口径）。
    // 根上只摆 `listen` 真会读的那四格：插件登记的过程表（`app.routes`）、ws 那一层（`app.serve`）、
    // 凭证域（闸问它）与日志那一格（「listening on ...」落在它上面）—— 一块不用的根也得是真的，
    // 摆一个空对象进去，`listen` 会在读这几格时当场炸，而那与这一份用例要验的事无关。
    // `serve` 交的是产品那一份（`wsServe`）：这条用例要看的就是一条真 ws；日志交一个不写的，用例输出里不要那几行
    app: {
      routes: new Routes(),
      serve: wsServe(),
      credentials,
      log: { warn: () => undefined, error: () => undefined },
    } as unknown as App,
    host: "127.0.0.1",
    port: 0,
    procedures,
    handlers,
    discoveryFile: join(dir, "host.json"),
    version: "0.0.0-test",
    dataRoot: dir,
  });
  running.push({ listening, dir });
  return { listening, dir, token };
}

/** 连上去，并把这一条记进要收的那一份 */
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

    // 三片推完、生成器返回：这一条流正常收场（`completed`），不是失败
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
    /** 宿主那一侧的实现在这里报一声「收下了」，用例才知道请求真的发出去了（在飞，不是还在排队） */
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

    // 先把拒绝那一支接上：等在飞的那一条时它先落地，没人接就是一条未处理的拒绝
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
    // 收工不等对端：这一条请求宿主永远不会答，`close()` 照样当场回来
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

    // 判死要等满注入的那个上界（`goneAfterMs`）：断满这么久就算没了，一条都不许提前
    const end = (await ended) as { kind: string; cause: unknown };
    expect(Date.now() - droppedAt).toBeLessThan(GONE_AFTER_MS + 2_000);
    expect(end.kind).toBe("lost");
    expect(isClientError(end.cause)).toBe(true);
    expect((end.cause as { code: string }).code).toBe("connection_lost");
    // 折之前的那一格还带着判死说了些什么：哪个地址、等了多久（也就是刚才注入的那个上界）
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
    /** 一个真时间绝不会取到的值：写进去的是注入的钟，一眼就看得出来 */
    const FIXED = 1_700_000_000_000;
    const { listening, token } = await startHost();
    const host = await connect(listening, { token, goneAfterMs: GONE_AFTER_MS, now: () => FIXED });
    // 连在手上：这一格是空的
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

    // 那一刻在断线那一下（`unlinked`）就写下了，判死要等满注入的上界：等流以 lost 收场，再看它还在
    expect(((await ended) as { kind: string }).kind).toBe("lost");
    expect(host.connection.lostAt).toBe(FIXED);
  }, 15_000);
});
