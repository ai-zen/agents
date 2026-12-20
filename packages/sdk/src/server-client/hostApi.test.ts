import { describe, expect, expectTypeOf, it } from "vitest";

import { controllersByName } from "../app/controller.js";
import { builtinControllers } from "../server/builtinControllers.js";
import { HostApiMismatch, hostApiOf, type HostTransport } from "./hostApi.js";

interface Call {
  readonly verb: "query" | "mutate" | "subscribe";
  readonly name: string;
  readonly input: unknown;
}

class Recorder implements HostTransport {
  readonly calls: Call[] = [];

  answer: (name: string, input: unknown) => unknown = () => ({});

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

  push(frame: unknown): void {
    this.onFrame?.(frame);
  }

  finish(end?: unknown): void {
    this.onEnd?.(end);
  }

  answered(): void {
    this.settle?.();
  }
}

function thrownBy(call: () => void): unknown {
  try {
    call();
    return undefined;
  } catch (cause) {
    return cause;
  }
}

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
  it("名字集合与内置控制器逐字相同，每一条的 kind 也照它", () => {
    const api = hostApiOf(new Recorder());

    const derived = api as unknown as Record<string, { readonly kind: string }>;
    const table = Object.fromEntries(
      [...controllersByName(builtinControllers)].map(([name, entry]) => [
        name,
        { kind: entry.kind },
      ]),
    );

    expect(Object.keys(derived).sort()).toEqual(Object.keys(table).sort());

    expect(Object.keys(derived)).toHaveLength(Object.keys(table).length);
    for (const [name, spec] of Object.entries(table)) {
      expect(derived[name]?.kind).toBe(spec.kind);
    }
  });

  it("入参先按表验：漏了一格的那一条发不出去，句子带过程名与那一格", async () => {
    const transport = new Recorder();
    const api = hostApiOf(transport);

    const call = api["session.history"].query as (input: unknown) => Promise<unknown>;

    const failure = await call({}).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(HostApiMismatch);
    expect((failure as HostApiMismatch).cell).toBe("input");
    expect((failure as HostApiMismatch).procedure).toBe("session.history");
    expect((failure as HostApiMismatch).message).toContain(
      "「session.history」的入参过不了表上那一份校验：sessionId：",
    );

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

    transport.push(chunk("四"));
    expect(frames).toHaveLength(3);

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
      "「session.update」是一条订阅，不是查询：这个条目要用 `subscribe` 叫，拿 `query` 叫只会被对端按「这条路没有这个动词」拒掉",
    );

    const wrong = api["session.history"].mutate as unknown as (input: unknown) => Promise<unknown>;
    await expect(wrong({ sessionId: "s1" })).rejects.toThrow(
      /「session.history」是一条查询，不是改动/,
    );
    expect(transport.calls).toEqual([]);
  });
});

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
