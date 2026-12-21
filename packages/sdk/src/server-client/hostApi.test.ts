import { describe, expect, expectTypeOf, it } from "vitest";

import { builtinRoutes } from "../plugins/trpc/routes/index.js";
import { HostApiMismatch, hostApiOf } from "./hostApi.js";
import type { HostConnection, HostStream, HostStreamEnd } from "./hostClient.js";

interface Call {
  readonly verb: "query" | "mutate" | "subscribe";
  readonly name: string;
  readonly input: unknown;
}

class Recorder implements HostConnection {
  readonly calls: Call[] = [];

  answer: (name: string, input: unknown) => unknown = () => ({});

  stopped = false;
  readonly gone = false;
  private onFrame: ((frame: unknown) => void) | undefined;
  private onEnd: ((end?: HostStreamEnd) => void) | undefined;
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
    onEnd: (end?: HostStreamEnd) => void,
  ): HostStream {
    this.calls.push({ verb: "subscribe", name, input });
    this.onFrame = onFrame;
    this.onEnd = onEnd;
    const settled = new Promise<void>((resolve) => {
      this.settle = resolve;
    });
    let ended = false;
    return {
      settled,
      get ended(): boolean {
        return ended;
      },
      stop: () => {
        ended = true;
        this.stopped = true;
        this.onFrame = undefined;
      },
    };
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  push(frame: unknown): void {
    this.onFrame?.(frame);
  }

  finish(end?: HostStreamEnd): void {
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
  it("名字集合与内置路由表逐字相同，每一条只挂它自己的那一个动词", () => {
    const api = hostApiOf(new Recorder());

    const derived = api as unknown as Record<string, object>;
    const table = Object.fromEntries(
      builtinRoutes
        .flatMap((routes) => Object.entries(routes))
        .map(([name, procedure]): [string, string] => {
          const kind = procedure._def.type;
          return [name, kind === "query" ? "query" : kind === "mutation" ? "mutate" : "subscribe"];
        }),
    );

    expect(Object.keys(derived).sort()).toEqual(Object.keys(table).sort());

    for (const [name, verb] of Object.entries(table)) {
      expect(Object.keys(derived[name]!)).toEqual([verb]);
    }
  });

  it("入参先按表验：漏了一格的那一条发不出去，句子带过程名与那一格", async () => {
    const connection = new Recorder();
    const api = hostApiOf(connection);

    const call = api["session.history"].query as (input: unknown) => Promise<unknown>;

    const failure = await call({}).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(HostApiMismatch);
    expect((failure as HostApiMismatch).cell).toBe("input");
    expect((failure as HostApiMismatch).procedure).toBe("session.history");
    expect((failure as HostApiMismatch).message).toContain(
      "「session.history」的入参未通过 schema 校验：sessionId：",
    );

    expect(connection.calls).toEqual([]);
  });

  it("对的入参原样过网：名字与入参一格不多、一格不少", async () => {
    const connection = new Recorder();
    connection.answer = () => ({ messages: [] });
    const api = hostApiOf(connection);

    await api["session.history"].query({ sessionId: "s1" });

    expect(connection.calls).toEqual([
      { verb: "query", name: "session.history", input: { sessionId: "s1" } },
    ]);
  });

  it("出参按表验：形状不对的当场抛，对的原样交回", async () => {
    const connection = new Recorder();
    const api = hostApiOf(connection);
    connection.answer = () => ({ messages: "这不是一个数组" });

    const failure = await api["session.history"]
      .query({ sessionId: "s1" })
      .catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(HostApiMismatch);
    expect((failure as HostApiMismatch).cell).toBe("output");
    expect((failure as HostApiMismatch).message).toContain(
      "「session.history」的出参未通过 schema 校验：messages：",
    );

    connection.answer = () => ({ messages: [{ id: "m1", role: "assistant" }] });
    const answer = await api["session.history"].query({ sessionId: "s1" });

    expect(answer).toEqual({ messages: [{ id: "m1", role: "assistant" }] });
  });

  it("订阅：三片按序到 onFrame，stop 之后传输被叫停、再来的片进不去", () => {
    const connection = new Recorder();
    const api = hostApiOf(connection);
    const frames: unknown[] = [];
    const ends: unknown[] = [];

    const stream = api["session.update"].subscribe(
      { sessionId: "s1" },
      (frame) => frames.push(frame),
      (end) => ends.push(end),
    );

    connection.push(chunk("一"));
    connection.push(chunk("二"));
    connection.push(chunk("三"));

    expect(frames).toEqual([chunk("一"), chunk("二"), chunk("三")]);
    expect(connection.calls).toEqual([
      { verb: "subscribe", name: "session.update", input: { sessionId: "s1" } },
    ]);

    stream.stop();

    expect(connection.stopped).toBe(true);

    connection.push(chunk("四"));
    expect(frames).toHaveLength(3);

    expect(ends).toEqual([]);
  });

  it("订阅：一片验不过就地抛，这一条当场停下，后面的片进不来", () => {
    const connection = new Recorder();
    const api = hostApiOf(connection);
    const frames: unknown[] = [];
    const stream = api["session.update"].subscribe({ sessionId: "s1" }, (frame) =>
      frames.push(frame),
    );

    connection.push(chunk("一"));

    const failure = thrownBy(() => connection.push({ sessionId: "s1" }));

    expect(failure).toBeInstanceOf(HostApiMismatch);
    expect((failure as HostApiMismatch).cell).toBe("output");
    expect((failure as HostApiMismatch).message).toContain(
      "「session.update」第 2 片未通过 schema 校验：update：",
    );

    expect(frames).toEqual([chunk("一")]);
    expect(connection.stopped).toBe(true);

    connection.push(chunk("三"));
    expect(frames).toEqual([chunk("一")]);

    expect(stream.settled).toBeInstanceOf(Promise);
  });

  it("订阅的收场按传输那一条：对端给的 end 原样交给 onEnd，settled 是传输那一份", async () => {
    const connection = new Recorder();
    const api = hostApiOf(connection);
    const ends: unknown[] = [];
    const stream = api["session.update"].subscribe(
      { sessionId: "s1" },
      () => {},
      (end) => ends.push(end),
    );

    connection.answered();
    await expect(stream.settled).resolves.toBeUndefined();

    connection.finish({ kind: "completed" });
    expect(ends).toEqual([{ kind: "completed" }]);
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

  it("每一条只挂自己的动词：查询只有 query，改动只有 mutate，订阅只有 subscribe", () => {
    expectTypeOf<keyof (typeof api)["session.history"]>().toEqualTypeOf<"query">();
    expectTypeOf<keyof (typeof api)["session.push"]>().toEqualTypeOf<"mutate">();
    expectTypeOf<keyof (typeof api)["session.update"]>().toEqualTypeOf<"subscribe">();
  });
});
