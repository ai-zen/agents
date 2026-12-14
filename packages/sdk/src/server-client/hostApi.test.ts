/**
 * 调用口那一层（`hostApi.ts`）：名字与形状从过程表派生、入参与出参各验一次、订阅那一路的片与收场。
 *
 * 这一份用一个「只把调用记下来的假传输」来测，不是 mock 宿主：它对过程名一概不懂，也不会自己拼一格
 * 形状 —— 这一层的判据正是「传输只认字符串路径，形状全在表上」。真 ws 的端到端在客户端仓那一笔。
 *
 * 名字那一组断言到「逐字相同」：多一个名字、少一个名字都要红，否则客户端按名字分派时会在运行期
 * 撞一句 `procedure-missing`，而那不是这一层能看见的。
 */
import { describe, expect, expectTypeOf, it } from "vitest";

import { coreProcedures } from "../link/coreProcedures.js";
import { HostApiMismatch, hostApiOf, type HostTransport } from "./hostApi.js";

/** 传输上收到的一次调用：`input` 原样留着，用来断言「没有额外包装、没有改形状」 */
interface Call {
  readonly verb: "query" | "mutate" | "subscribe";
  readonly name: string;
  readonly input: unknown;
}

/**
 * 假传输：每次调用记一笔，答复与片由用例自己给。
 *
 * 订阅那一档把 `onFrame` / `onEnd` 留在手上，用例于是能分开两件事：这一层验了什么、传输交了什么。
 * `stop()` 只记一格 `stopped`（真传输在那里退订，这一层不关心怎么停的）。
 */
class Recorder implements HostTransport {
  readonly calls: Call[] = [];
  /** 查与改怎么答；用例按需要换 */
  answer: (name: string, input: unknown) => unknown = () => ({});
  /** 这一条流被叫停过没有 */
  stopped = false;
  private onFrame: ((frame: unknown) => void) | undefined;
  private onEnd: ((end?: unknown) => void) | undefined;
  private settle: (() => void) | undefined;

  query(name: string, input: unknown): Promise<unknown> {
    this.calls.push({ verb: "query", name, input });
    return Promise.resolve(this.answer(name, input));
  }

  mutate(name: string, input: unknown): Promise<unknown> {
    this.calls.push({ verb: "mutate", name, input });
    return Promise.resolve(this.answer(name, input));
  }

  subscribe(
    name: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end?: unknown) => void,
  ): Promise<{ stop(): void; settled: Promise<void> }> {
    this.calls.push({ verb: "subscribe", name, input });
    this.onFrame = onFrame;
    this.onEnd = onEnd;
    const settled = new Promise<void>((resolve) => {
      this.settle = resolve;
    });
    return Promise.resolve({
      settled,
      stop: () => {
        this.stopped = true;
      },
    });
  }

  /** 推一片。片验不过时这一层当场抛，抛回这里 —— 也就是「传输那一侧的调用栈」 */
  push(frame: unknown): void {
    this.onFrame?.(frame);
  }

  /** 对端收场。`end` 那一格是传输自己的说法，这一层只往下递 */
  finish(end?: unknown): void {
    this.onEnd?.(end);
  }

  /** 对端对这条流有过一次答复 */
  answered(): void {
    this.settle?.();
  }
}

/** 把一次同步的抛收成值：断言要看的是那一句里的格子，不只是「抛了」 */
function thrownBy(call: () => void): unknown {
  try {
    call();
    return undefined;
  } catch (cause) {
    return cause;
  }
}

/** `session.update` 的一条正常片子（正文增量那一路）：表上那一份认它 */
function chunk(text: string): unknown {
  return {
    sessionId: "s1",
    update: {
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "text", text },
    },
  };
}

describe("按表派生的调用口", () => {
  it("名字集合与过程表逐字相同，每一条的 kind 也照表", () => {
    const api = hostApiOf(new Recorder());
    // 按名字索取的调用表在这里当成一张普通表读：键的联合类型在类型上已经验过
    const derived = api as unknown as Record<string, { readonly kind: string }>;
    const table = coreProcedures as Record<string, { readonly kind: string }>;

    expect(Object.keys(derived).sort()).toEqual(Object.keys(table).sort());
    // 条数不再钉死一个数：`TRD.md` §9/§10 要求模块那几条过程搬出核心表（`handoff.start` 那三条已经
    // 搬走），于是这个数会随「哪几条归模块」而变 —— 钉死它只会在每次搬模块时逼人改用例，而它证明不了
    // 任何行为。真正该钉的是上面那一句：派生出来的名字集合与表逐字相同，一条不多一条不少
    expect(Object.keys(derived)).toHaveLength(Object.keys(table).length);
    for (const [name, spec] of Object.entries(table)) {
      expect(derived[name]?.kind).toBe(spec.kind);
    }
  });

  it("入参先按表验：漏了一格的那一条发不出去，句子带过程名与那一格", async () => {
    const transport = new Recorder();
    const api = hostApiOf(transport);
    // 故意漏掉必填那一格：正常调用在类型上就编不过（见下面那一组类型断言），
    // 这里模拟的是「按名字分派」—— 名字是运行期算出来的，类型那一层已经拦不住
    const call = api["session.history"].query as (input: unknown) => Promise<unknown>;

    const failure = await call({}).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(HostApiMismatch);
    expect((failure as HostApiMismatch).cell).toBe("input");
    expect((failure as HostApiMismatch).procedure).toBe("session.history");
    expect((failure as HostApiMismatch).message).toContain(
      "「session.history」的入参过不了表上那一份校验：sessionId：",
    );
    // 错的格不过网：一条请求都没发出去
    expect(transport.calls).toEqual([]);
  });

  it("对的入参原样过网：名字与入参一格不多、一格不少", async () => {
    const transport = new Recorder();
    transport.answer = () => ({ messages: [] });
    const api = hostApiOf(transport);

    await api["session.history"].query({ sessionId: "s1" });

    expect(transport.calls).toEqual([
      { verb: "query", name: "session.history", input: { sessionId: "s1" } },
    ]);
  });

  it("出参按表验：形状不对的当场抛，对的原样交回", async () => {
    const transport = new Recorder();
    const api = hostApiOf(transport);
    transport.answer = () => ({ messages: "这不是一个数组" });

    const failure = await api["session.history"]
      .query({ sessionId: "s1" })
      .catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(HostApiMismatch);
    expect((failure as HostApiMismatch).cell).toBe("output");
    expect((failure as HostApiMismatch).message).toContain(
      "「session.history」的出参过不了表上那一份校验：messages：",
    );

    transport.answer = () => ({ messages: [{ id: "m1", role: "assistant" }] });
    const answer = await api["session.history"].query({ sessionId: "s1" });

    // 原样交回：这一层不改写、不补格、不挑拣
    expect(answer).toEqual({ messages: [{ id: "m1", role: "assistant" }] });
  });

  it("订阅：三片按序到 onFrame，stop 之后传输被叫停、再来的片进不去", async () => {
    const transport = new Recorder();
    const api = hostApiOf(transport);
    const frames: unknown[] = [];
    const ends: unknown[] = [];

    const stream = await api["session.update"].subscribe(
      { sessionId: "s1" },
      (frame) => frames.push(frame),
      (end) => ends.push(end),
    );

    transport.push(chunk("一"));
    transport.push(chunk("二"));
    transport.push(chunk("三"));

    expect(frames).toEqual([chunk("一"), chunk("二"), chunk("三")]);
    expect(transport.calls).toEqual([
      { verb: "subscribe", name: "session.update", input: { sessionId: "s1" } },
    ]);

    stream.stop();

    expect(transport.stopped).toBe(true);
    // 传输那一侧还在推（假传输不会自己停）：这一层也得挡住
    transport.push(chunk("四"));
    expect(frames).toHaveLength(3);
    // 自己叫停的那一次不叫 onEnd
    expect(ends).toEqual([]);
  });

  it("订阅：一片验不过就地抛，这一条当场停下，后面的片进不来", async () => {
    const transport = new Recorder();
    const api = hostApiOf(transport);
    const frames: unknown[] = [];
    const stream = await api["session.update"].subscribe({ sessionId: "s1" }, (frame) =>
      frames.push(frame),
    );

    transport.push(chunk("一"));

    // 少一整格的那种坏片：`update` 那一格不在。抛在推片这一次调用上 —— 也就是传输那一侧的调用栈
    const failure = thrownBy(() => transport.push({ sessionId: "s1" }));

    expect(failure).toBeInstanceOf(HostApiMismatch);
    expect((failure as HostApiMismatch).cell).toBe("output");
    expect((failure as HostApiMismatch).message).toContain(
      "「session.update」第 2 片过不了表上那一份校验：update：",
    );

    expect(frames).toEqual([chunk("一")]);
    expect(transport.stopped).toBe(true);

    transport.push(chunk("三"));
    expect(frames).toEqual([chunk("一")]);
    // 收场后就结束了：`settled` 这一格仍是传输那一份，这里只是把它交出去
    expect(stream.settled).toBeInstanceOf(Promise);
  });

  it("订阅的收场按传输那一条：对端给的 end 原样交给 onEnd，settled 是传输那一份", async () => {
    const transport = new Recorder();
    const api = hostApiOf(transport);
    const ends: unknown[] = [];
    const stream = await api["session.update"].subscribe(
      { sessionId: "s1" },
      () => {},
      (end) => ends.push(end),
    );

    transport.answered();
    await expect(stream.settled).resolves.toBeUndefined();

    transport.finish({ kind: "completed" });
    expect(ends).toEqual([{ kind: "completed" }]);
  });

  it("拿错动词：运行期说清这一条该用哪个动词，且一条请求都没发出去", async () => {
    const transport = new Recorder();
    const api = hostApiOf(transport);
    const misuse = api["session.update"].query as unknown as (input: unknown) => Promise<unknown>;

    const failure = await misuse({ sessionId: "s1" }).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(HostApiMismatch);
    expect((failure as HostApiMismatch).cell).toBe("verb");
    expect((failure as HostApiMismatch).message).toBe(
      "「session.update」是一条订阅，不是查询：这一条要用 `subscribe` 叫，拿 `query` 叫只会被对端按「这条路没有这个动词」拒掉",
    );

    const wrong = api["session.history"].mutate as unknown as (input: unknown) => Promise<unknown>;
    await expect(wrong({ sessionId: "s1" })).rejects.toThrow(
      /「session.history」是一条查询，不是改动/,
    );
    expect(transport.calls).toEqual([]);
  });
});

/**
 * 类型那一侧：这两处编得过就是「形状从表推出来了」，编不过就是没推出来（`pnpm test` 的 pretest
 * 会跑 `tsc -p tsconfig.test.json`，所以下面这几行本身也在判据里）。
 */
describe("调用口的类型", () => {
  const api = hostApiOf(new Recorder());

  it("查那一条收的正是表上那一格，交回的是 Promise", () => {
    expectTypeOf<Parameters<(typeof api)["session.history"]["query"]>[0]>().toEqualTypeOf<{
      sessionId: string;
      after?: string;
    }>();
  });

  it("订阅那一条的 query / mutate 收不了任何入参", () => {
    expectTypeOf(api["session.update"].query).parameters.toEqualTypeOf<never[]>();
    expectTypeOf(api["session.update"].mutate).parameters.toEqualTypeOf<never[]>();
  });
});
