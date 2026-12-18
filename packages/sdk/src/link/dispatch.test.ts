/**
 * 进程内的调用口（`hostDispatchOf`）那一份：三档动词、两份校验、失败分类，以及订阅的三种收场。
 *
 * 为什么这一份要用真台面而不是造一张假表：这一层要证的正是「与 `listen` 那一侧看到的是同一批过程、
 * 同一句错」，而假表只能证它自己前后一致。所以这里用一个真 `App`（`testbed()` 那一个，内存库、不绑
 * 端口）、一颗真装的插件（`probe`），再走 `hostDispatchOf(app)` 取调用口。
 *
 * 钉住的六件事：
 *
 * 1. 查与改走同一张表（含插件 `app.routes.register` 登记进来的那几条，以及核心表那 71 条）；
 * 2. 入参验不过、动词拿错、名字不在表上，三个结论与线上那一侧逐格相同（分类与码都一样）；
 * 3. 实现抛出来的失败：`HostError` 原样过，其余折成 `internal`；出参漂了也是 `internal`；
 * 4. `ctx.signal` 在进程内不给时是 `undefined`（今天只有 `runtime.agent.runOnce` 读它）；
 * 5. 订阅的三档收场：跑完（`completed`）、中途抛（`lost`）、自己 `stop()`（不叫 `onEnd`），以及
 *    某一片出参漂了（`lost`，且那一片不交出去）；
 * 6. 表上有名字而实现表没跟上时当场抛（与 `createHostApiRouter` 同一句话）。
 *
 * 第 6 条只能靠替换 `app.routes.handlers` 造出来：`Routes.register` 在登记那一刻就核过「表与实现
 * 的键集对得上」，因此正常装出来的根上不会有那种漂移 —— 那一格是防装配写错的，不是今天跑得到的路。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { testbed, type McpTestbed } from "../../test/bed.js";
import type { Plugin } from "../app/Plugin.js";
import { hostDispatchOf, type HostDispatch } from "./dispatch.js";
import { HostError } from "./hostError.js";
import { procedure, type HandlersOf, type ProcedureTable } from "./Procedures.js";
import type { HostStreamEnd } from "./stream.js";

/** 手推的一条流（`probe.late`）：用例这边 `push` 一片，生成器就交一片；`close` 之后它以「跑完」收场 */
interface Channel {
  push(n: number): void;
  close(): void;
  stream(): AsyncIterable<{ n: number }>;
  /** 生成器真的跑到 `finally` 了没有：`stop()` 之后它要等下一次醒来才收尾，这条用例才能看见那一步 */
  detached(): boolean;
}

function channel(): Channel {
  const queue: number[] = [];
  let notify: (() => void) | undefined;
  let closed = false;
  let gone = false;
  return {
    push(n: number): void {
      queue.push(n);
      notify?.();
    },
    close(): void {
      closed = true;
      notify?.();
    },
    async *stream(): AsyncIterable<{ n: number }> {
      try {
        for (;;) {
          const next = queue.shift();
          if (next !== undefined) {
            yield { n: next };
            continue;
          }
          if (closed) return;
          await new Promise<void>((resolve) => {
            notify = resolve;
          });
        }
      } finally {
        gone = true;
      }
    },
    detached: () => gone,
  };
}

/** 这一份用例共用那一条手推的流：每一条用例之前换一个新的，于是片不会串到别的用例上 */
let late = channel();

/** `probe` 交回的那几条过程：查、改、订阅各一条，外加四条故意不成立的 */
const probeProcedures = {
  "probe.echo": procedure({
    kind: "query",
    input: z.object({ text: z.string() }),
    output: z.object({ echoed: z.string() }),
  }),
  "probe.double": procedure({
    kind: "mutation",
    input: z.object({ n: z.number() }),
    output: z.object({ doubled: z.number() }),
  }),
  /** 登记表与实现表各写一份（判据是「两个出口看到同一张表」） */
  "probe.whoami": procedure({
    kind: "query",
    input: z.void(),
    output: z.object({ hasSignal: z.boolean() }),
  }),
  "probe.boom": procedure({ kind: "query", input: z.void(), output: z.void() }),
  "probe.drift": procedure({
    kind: "query",
    input: z.void(),
    output: z.object({ ok: z.boolean() }),
  }),
  "probe.ticks": procedure({
    kind: "subscription",
    input: z.object({ count: z.number() }),
    output: z.object({ n: z.number() }),
  }),
  "probe.late": procedure({
    kind: "subscription",
    input: z.void(),
    output: z.object({ n: z.number() }),
  }),
  /** 一条流都交不出来就抛（`session.update` 撞上没有活物那一段时就是这个形状） */
  "probe.broken": procedure({
    kind: "subscription",
    input: z.void(),
    output: z.object({ n: z.number() }),
  }),
  /** 交了一片之后断掉 */
  "probe.half": procedure({
    kind: "subscription",
    input: z.void(),
    output: z.object({ n: z.number() }),
  }),
  /** 交出去的那一片过不了表上那份 schema */
  "probe.rag": procedure({
    kind: "subscription",
    input: z.void(),
    output: z.object({ n: z.number() }),
  }),
} satisfies ProcedureTable;

const probeHandlers = {
  "probe.echo": ({ text }) => ({ echoed: text }),
  "probe.double": ({ n }) => ({ doubled: n * 2 }),
  "probe.whoami": (_input, ctx) => ({ hasSignal: ctx.signal !== undefined }),
  "probe.boom": () => {
    throw new Error("实现自己炸了");
  },
  // 故意交一个不合出参 schema 的值：这一条判的是「出参漂了按 internal 折」
  "probe.drift": () => ({ ok: "这不是布尔" }) as unknown as { ok: boolean },
  "probe.ticks": async function* ({ count }) {
    for (let n = 1; n <= count; n += 1) yield { n };
  },
  "probe.late": async function* () {
    yield* late.stream();
  },
  "probe.broken": async function* () {
    throw new HostError("not-found", "session-missing", "库上没有这一段会话：p1");
  },
  "probe.half": async function* () {
    yield { n: 1 };
    throw new HostError("busy", "input-paused", "这一条流断了");
  },
  "probe.rag": async function* () {
    yield { n: "这不是数" } as unknown as { n: number };
  },
} satisfies HandlersOf<typeof probeProcedures>;

/** 这一颗插件只干一件事：把它那十条登记进根上（`app.routes.register`），于是两个出口都看得见 */
const probe: Plugin = {
  id: "probe",
  install(app): void {
    app.routes.register(probeProcedures, probeHandlers);
  },
};

/** 这一份起过的台面：`afterEach` 逐个收掉（不然内存里的 App 与临时数据根留着；这一份一条端口都没绑） */
const opened: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of opened.splice(0)) await bed.dispose();
});

/** 起一台真 App 并取它的进程内调用口 */
async function dispatchOf(): Promise<{ dispatch: HostDispatch; app: McpTestbed["app"] }> {
  const bed = await testbed("aiz-dispatch-");
  opened.push(bed);
  bed.app.install(probe);
  return { dispatch: hostDispatchOf(bed.app), app: bed.app };
}

/**
 * 这一次调用本该失败：把那条失败取回来。
 *
 * 直接 `.catch((one) => one)` 取到期的是 `unknown`，每一条断言前都要再判一次类型；而「本该失败却成功」
 * 那种情形必须当场让用例红，不能静静地往下跑。
 */
async function rejection(promise: Promise<unknown>): Promise<HostError> {
  const failed = await promise.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  if (failed === undefined) throw new Error("这一次调用本该失败，却成功了");
  return failed as HostError;
}

describe("hostDispatchOf：查与改", () => {
  it("查与改各自走表上那一条，插件登记进来的过程与核心表都在同一张表上", async () => {
    const { dispatch } = await dispatchOf();
    await expect(dispatch.query("probe.echo", { text: "第一行" })).resolves.toEqual({
      echoed: "第一行",
    });
    await expect(dispatch.mutate("probe.double", { n: 21 })).resolves.toEqual({ doubled: 42 });
    // 核心表那一条也在：握手答的是同一份过程名与版本号
    const hello = (await dispatch.query("host.initialize", undefined)) as {
      protocolVersion: number;
      procedures: string[];
    };
    expect(hello.protocolVersion).toBe(1);
    expect(hello.procedures).toContain("probe.echo");
    expect(hello.procedures).toContain("session.update");
  });

  it("入参过不了表上那份 schema：invalid-params / input-invalid（与线上折出来的是同一格）", async () => {
    const { dispatch } = await dispatchOf();
    const failure = await rejection(dispatch.query("probe.echo", { text: 42 }));
    expect(failure).toBeInstanceOf(HostError);
    expect(failure.category).toBe("invalid-params");
    expect(failure.code).toBe("input-invalid");
    // 句子指得出是哪一条、哪一格
    expect(failure.message).toContain("probe.echo");
    expect(failure.message).toContain("text");
  });

  it("动词拿错与名字不在表上：两个都是 not-found / procedure-missing（线上只有一个码可答）", async () => {
    const { dispatch } = await dispatchOf();
    const wrongVerb = await rejection(dispatch.mutate("probe.echo", { text: "hi" }));
    expect(wrongVerb.category).toBe("not-found");
    expect(wrongVerb.code).toBe("procedure-missing");
    expect(wrongVerb.message).toContain("probe.echo");

    const noSuchName = await rejection(dispatch.query("probe.nope", undefined));
    expect(noSuchName.category).toBe("not-found");
    expect(noSuchName.code).toBe("procedure-missing");
    expect(noSuchName.message).toContain("probe.nope");

    // 订阅那一档拿 query 叫：（`session.update` 是订阅）
    const subscribeAsQuery = await rejection(
      dispatch.query("session.update", { sessionId: "s1" }),
    );
    expect(subscribeAsQuery.code).toBe("procedure-missing");
  });

  it("实现抛出来的失败：HostError 原样过、裸 Error 折成 internal；出参漂了也是 internal", async () => {
    const { dispatch } = await dispatchOf();

    const hostFailure = await rejection(dispatch.query("probe.boom", undefined));
    expect(hostFailure.category).toBe("internal");
    expect(hostFailure.code).toBe("internal");
    expect(hostFailure.message).toContain("实现自己炸了");

    const drifted = await rejection(dispatch.query("probe.drift", undefined));
    expect(drifted.category).toBe("internal");
    expect(drifted.message).toContain("出参过不了表上那一份校验");
  });

  it("`HostError` 的分类与码原样留给调用方（`not-found` 那一档是上层按它分支的那一格）", async () => {
    const { dispatch } = await dispatchOf();
    // 借一条真过程：`session.history` 认不出那一段会话时抛的是 `not-found` / `session-missing`
    const failure = await rejection(
      dispatch.query("session.history", { sessionId: "没有这一段" }),
    );
    expect(failure).toBeInstanceOf(HostError);
    expect(failure.category).toBe("not-found");
  });

  it("ctx.signal：不给就是 undefined，给了就原样交到实现手上", async () => {
    const { dispatch } = await dispatchOf();
    await expect(dispatch.query("probe.whoami", undefined)).resolves.toEqual({ hasSignal: false });

    const controller = new AbortController();
    await expect(
      dispatch.query("probe.whoami", undefined, controller.signal),
    ).resolves.toEqual({ hasSignal: true });
  });
});

describe("hostDispatchOf：订阅", () => {
  /** 收片的去处与收场的记录：三条用例共用这一份形状 */
  function recorder(): {
    frames: unknown[];
    ends: HostStreamEnd[];
    onFrame: (frame: unknown) => void;
    onEnd: (end: HostStreamEnd) => void;
  } {
    const frames: unknown[] = [];
    const ends: HostStreamEnd[] = [];
    return {
      frames,
      ends,
      onFrame: (frame) => {
        frames.push(frame);
      },
      onEnd: (end) => {
        ends.push(end);
      },
    };
  }

  it("跑完那一条：片按序到齐、settled 解开、ended 为真、onEnd 收到 completed 恰好一次", async () => {
    const { dispatch } = await dispatchOf();
    const { frames, ends, onFrame, onEnd } = recorder();

    const stream = await dispatch.subscribe("probe.ticks", { count: 3 }, onFrame, onEnd);
    await stream.settled;
    // 等它自然跑完（`onEnd` 是最后一拍）
    await new Promise<void>((resolve) => {
      const tick = (): void => {
        if (stream.ended) return resolve();
        setTimeout(tick, 1);
      };
      tick();
    });

    expect(frames).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(stream.ended).toBe(true);
    expect(ends).toEqual([{ kind: "completed" }]);
  });

  it("头一次取就抛（有一段会话没有活物就是这么答的）：不 rejects，而是 lost + settled 解开 + ended", async () => {
    const { dispatch } = await dispatchOf();
    const { frames, ends, onFrame, onEnd } = recorder();

    const stream = await dispatch.subscribe("probe.broken", undefined, onFrame, onEnd);
    await stream.settled;

    expect(frames).toEqual([]);
    expect(stream.ended).toBe(true);
    expect(ends).toHaveLength(1);
    const end = ends[0]!;
    expect(end.kind).toBe("lost");
    if (end.kind === "lost") {
      expect(end.cause).toBeInstanceOf(HostError);
      expect((end.cause as HostError).category).toBe("not-found");
    }
  });

  it("交了一片之后断掉：那一片照旧到，onEnd 是 lost 且带着那条失败的原话", async () => {
    const { dispatch } = await dispatchOf();
    const { frames, ends, onFrame, onEnd } = recorder();

    const stream = await dispatch.subscribe("probe.half", undefined, onFrame, onEnd);
    await stream.settled;
    await new Promise<void>((resolve) => {
      const tick = (): void => {
        if (stream.ended) return resolve();
        setTimeout(tick, 1);
      };
      tick();
    });

    expect(frames).toEqual([{ n: 1 }]);
    const end = ends[0]!;
    expect(end.kind).toBe("lost");
    if (end.kind === "lost") expect((end.cause as HostError).message).toContain("这一条流断了");
  });

  it("某一片出参漂了：那一片不交出去，收场是 lost 且折成 internal", async () => {
    const { dispatch } = await dispatchOf();
    const { frames, ends, onFrame, onEnd } = recorder();

    const stream = await dispatch.subscribe("probe.rag", undefined, onFrame, onEnd);
    await new Promise<void>((resolve) => {
      const tick = (): void => {
        if (stream.ended) return resolve();
        setTimeout(tick, 1);
      };
      tick();
    });

    expect(frames).toEqual([]);
    const end = ends[0]!;
    expect(end.kind).toBe("lost");
    if (end.kind === "lost") {
      expect((end.cause as HostError).category).toBe("internal");
      expect((end.cause as HostError).message).toContain("出参过不了表上那一份校验");
    }
  });

  it("自己 stop()：此后一片都不交、ended 为真、onEnd 一次也不叫（连后面那些片也不叫）", async () => {
    late = channel();
    const { dispatch } = await dispatchOf();
    const { frames, ends, onFrame, onEnd } = recorder();

    const stream = await dispatch.subscribe("probe.late", undefined, onFrame, onEnd);
    late.push(1);
    await stream.settled;
    expect(frames).toEqual([{ n: 1 }]);

    stream.stop();
    expect(stream.ended).toBe(true);

    // 停之后再推两片：一片都不该到，也不该有 onEnd
    late.push(2);
    late.push(3);
    // 再让生成器自己收尾一次（它挂在 await 上，`return()` 要等下一次醒来才跑得到 finally）
    late.close();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });

    expect(frames).toEqual([{ n: 1 }]);
    expect(ends).toEqual([]);
    expect(late.detached()).toBe(true);
  });

  it("订阅的叫法本身不成立（拿 mutate 叫它）：当场以 procedure-missing 失败，不挂任何流", async () => {
    const { dispatch } = await dispatchOf();
    const { onFrame, onEnd } = recorder();
    const failure = await rejection(dispatch.mutate("probe.ticks", { count: 1 }));
    expect(failure.code).toBe("procedure-missing");
    // 另一档：入参过不了
    const inputFailure = await rejection(
      dispatch.subscribe("probe.ticks", { count: "三条" }, onFrame, onEnd),
    );
    expect(inputFailure.category).toBe("invalid-params");
    expect(inputFailure.code).toBe("input-invalid");
  });
});

describe("hostDispatchOf：装配那一侧", () => {
  it("表上有名字而实现表没跟上：建调用口那一趟就抛，句子与 createHostApiRouter 那句相同", async () => {
    const bed = await testbed("aiz-dispatch-");
    opened.push(bed);
    bed.app.install(probe);
    // `Routes.register` 在登记那一刻就核过键集，所以要造出「表并了而实现没并」这一种装配写错，
    // 只能把实现那一半替换成空的 —— 判据读的就是 `app.routes.handlers()`
    vi.spyOn(bed.app.routes, "handlers").mockReturnValue({});
    expect(() => hostDispatchOf(bed.app)).toThrow(/过程表上有名字没有对应的实现/);
    vi.restoreAllMocks();
  });

  it("`extra` 盖掉的那几格用调用方给的实现（`host.shutdown` 那一格就是这么接进来的）", async () => {
    const bed = await testbed("aiz-dispatch-");
    opened.push(bed);
    let asked = false;
    const dispatch = hostDispatchOf(bed.app, {
      "host.shutdown": () => {
        asked = true;
        return { accepted: true as const };
      },
    });
    await expect(dispatch.mutate("host.shutdown", undefined)).resolves.toEqual({ accepted: true });
    expect(asked).toBe(true);
  });
});
