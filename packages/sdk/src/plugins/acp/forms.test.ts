import type { AnyMessage, Stream } from "@agentclientprotocol/sdk/experimental/v2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { until } from "../../../test/bed.js";
import { stderrLog } from "../../app/ports.js";
import type { FormRequest, FormSchema } from "../../modules/form/types.js";
import type { HostStream, HostStreamEnd } from "../../app/stream.js";
import type { AcpServices } from "./services.js";
import { AcpAgent } from "./agent.js";
import {
  elicitationFormAdvertised,
  elicitationSchemaOf,
  formAnswerOf,
  formFrameOf,
  formRouteOf,
  FormAsks,
} from "./forms.js";

function handoffForm(overrides: Partial<FormRequest> = {}): FormRequest {
  return {
    id: "f1",
    sessionId: "s1",
    message: "这一轮接着跑还是交给我？",
    requestedSchema: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          title: "下一步",
          enum: ["ask", "next"],
          enumNames: ["问我", "接力"],
        },
      },
      required: ["mode"],
    },
    blocking: false,
    createdAt: 1,
    ...overrides,
  };
}

describe("一张表折成 ACP 的 ElicitationSchema", () => {
  it("有 enumNames 的单选折成 oneOf: [{const,title}]，enumNames 不进发出去的那一份", () => {
    const mapped = elicitationSchemaOf(handoffForm().requestedSchema);
    expect(mapped).toEqual({
      type: "object",
      properties: {
        mode: {
          type: "string",
          title: "下一步",
          oneOf: [
            { const: "ask", title: "问我" },
            { const: "next", title: "接力" },
          ],
        },
      },
      required: ["mode"],
    });
    expect(JSON.stringify(mapped)).not.toContain("enumNames");
  });

  it("只有 enum 的单选原样给 enum，没有 oneOf", () => {
    const mapped = elicitationSchemaOf({
      type: "object",
      properties: { pick: { type: "string", enum: ["a", "b"] } },
    });
    expect(mapped).toEqual({
      type: "object",
      properties: { pick: { type: "string", enum: ["a", "b"] } },
    });
  });

  it("四类字段与 required 一对一折过去", () => {
    const schema: FormSchema = {
      type: "object",
      properties: {
        name: {
          type: "string",
          title: "名字",
          description: "写全名",
          default: "无名",
          format: "email",
          minLength: 1,
          maxLength: 40,
        },
        ratio: { type: "number", minimum: 0, maximum: 1, default: 0.5 },
        count: { type: "integer", title: "几个", minimum: 0, maximum: 9, default: 3 },
        yes: { type: "boolean", description: "要不要", default: false },
        tags: {
          type: "array",
          title: "标签",
          items: { type: "string", enum: ["a", "b"], enumNames: ["甲", "乙"] },
          default: ["a"],
          minItems: 1,
          maxItems: 2,
        },
      },
      required: ["name", "count"],
    };
    expect(elicitationSchemaOf(schema)).toEqual({
      type: "object",
      properties: {
        name: {
          type: "string",
          title: "名字",
          description: "写全名",
          default: "无名",
          format: "email",
          minLength: 1,
          maxLength: 40,
        },
        ratio: { type: "number", minimum: 0, maximum: 1, default: 0.5 },
        count: { type: "integer", title: "几个", minimum: 0, maximum: 9, default: 3 },
        yes: { type: "boolean", description: "要不要", default: false },

        tags: {
          type: "array",
          title: "标签",
          items: {
            anyOf: [
              { const: "a", title: "甲" },
              { const: "b", title: "乙" },
            ],
          },
          default: ["a"],
          minItems: 1,
          maxItems: 2,
        },
      },
      required: ["name", "count"],
    });
  });

  it("没写 required 的那一份里也没有这一格（空数组不发出去）", () => {
    const mapped = elicitationSchemaOf({ type: "object", properties: {} });
    expect(mapped).toEqual({ type: "object", properties: {} });
  });

  it("对不上 ACP schema 的那几格折不出来（交回 undefined，调用方据此回 cancel）", () => {
    expect(
      elicitationSchemaOf({
        type: "object",
        properties: { pick: { type: "string", enum: ["a", "b"], enumNames: ["只有一条"] } },
      }),
    ).toBeUndefined();

    expect(
      elicitationSchemaOf({ type: "object", properties: { pick: { type: "string", enum: [] } } }),
    ).toBeUndefined();

    expect(
      elicitationSchemaOf({
        type: "object",
        properties: { name: { type: "string", minLength: -1 } },
      }),
    ).toBeUndefined();

    expect(
      elicitationSchemaOf({
        type: "object",
        properties: { count: { type: "integer", minimum: 1.5 } },
      }),
    ).toBeUndefined();

    expect(
      elicitationSchemaOf({
        type: "object",
        properties: { tags: { type: "array", items: { type: "string", enum: [] } } },
      }),
    ).toBeUndefined();

    expect(
      elicitationSchemaOf({
        type: "object",
        properties: { name: { type: "string" } },
        required: ["nope"],
      }),
    ).toBeUndefined();
  });
});

describe("一张表这条连接上的去处", () => {
  it("客户端没广告表单能力：这一层自己答 cancel", () => {
    const route = formRouteOf(handoffForm(), false);
    expect(route.kind).toBe("cancel");
  });

  it("广告了：发一份 mode: form 的 elicitation/create，sessionId 与 message 原样", () => {
    const form = handoffForm();
    const route = formRouteOf(form, true);
    expect(route.kind).toBe("ask");
    if (route.kind !== "ask") return;
    expect(route.params).toEqual({
      mode: "form",
      sessionId: "s1",
      message: form.message,
      requestedSchema: elicitationSchemaOf(form.requestedSchema),
    });

    expect(JSON.stringify(route.params)).not.toContain("enumNames");
  });

  it("广告了、但这一张折不成 ACP 那一份：按「这条通道带不了」回 cancel", () => {
    const form = handoffForm({
      requestedSchema: {
        type: "object",
        properties: { pick: { type: "string", enum: ["a", "b"], enumNames: ["只有一条"] } },
      },
    });
    expect(formRouteOf(form, true).kind).toBe("cancel");
  });

  it("能力那一格只看 capabilities.elicitation.form 在不在、是不是 null", () => {
    expect(elicitationFormAdvertised({ elicitation: { form: {} } })).toBe(true);

    expect(elicitationFormAdvertised({ elicitation: { url: {} } })).toBe(false);
    expect(elicitationFormAdvertised({ elicitation: { form: null } })).toBe(false);
    expect(elicitationFormAdvertised({ elicitation: {} })).toBe(false);
    expect(elicitationFormAdvertised({})).toBe(false);
    expect(elicitationFormAdvertised(undefined)).toBe(false);
  });
});

describe("客户端那份答复折回 form.answer", () => {
  it("accept 带内容，四类值原样过去", () => {
    expect(
      formAnswerOf({
        action: "accept",
        content: { mode: "next", times: 2, sure: true, tags: ["a", "b"] },
      }),
    ).toEqual({
      action: "accept",
      content: { mode: "next", times: 2, sure: true, tags: ["a", "b"] },
    });
  });

  it("accept 上没带内容（省略与 null 同义）就是一份空内容", () => {
    expect(formAnswerOf({ action: "accept" })).toEqual({ action: "accept", content: {} });
    expect(formAnswerOf({ action: "accept", content: null })).toEqual({
      action: "accept",
      content: {},
    });
  });

  it("decline 与 cancel 原样，都不带内容", () => {
    expect(formAnswerOf({ action: "decline" })).toEqual({ action: "decline" });
    expect(formAnswerOf({ action: "cancel" })).toEqual({ action: "cancel" });
  });

  it("认不出来的那一档按 cancel 折（ACP schema 上那一支写的就是这一句）", () => {
    expect(formAnswerOf({ action: "_custom" })).toEqual({ action: "cancel" });
    expect(formAnswerOf({ action: "_future", more: 1 })).toEqual({ action: "cancel" });
  });

  it("accept 的内容里有不属于那四类的值：整份交回 undefined", () => {
    expect(formAnswerOf({ action: "accept", content: { deep: { a: 1 } } })).toBeUndefined();
    expect(formAnswerOf({ action: "accept", content: { nums: [1, 2] } })).toBeUndefined();
  });
});

describe("一片 _form 读得出读不出", () => {
  it("别的片一律不是它", () => {
    expect(
      formFrameOf({ sessionId: "s1", update: { sessionUpdate: "state_update", state: "idle" } }),
    ).toEqual({ kind: "other" });
    expect(formFrameOf(undefined)).toEqual({ kind: "other" });
    expect(formFrameOf({ sessionId: "s1" })).toEqual({ kind: "other" });
  });

  it("读得出来的那一片交出会话与那几张表", () => {
    const form = handoffForm();
    expect(
      formFrameOf({ sessionId: "s1", update: { sessionUpdate: "_form", forms: [form] } }),
    ).toEqual({ kind: "shown", sessionId: "s1", forms: [form] });
  });

  it("是 _form 但那一份读不动：另记一种，留得到一行日志", () => {
    const broken = formFrameOf({ sessionId: "s1", update: { sessionUpdate: "_form" } });
    expect(broken.kind).toBe("broken");
  });
});

describe("问过的那几张表", () => {
  it("同一张问过一次就不再给第二个中止器（帧会重发）", () => {
    const asks = new FormAsks();
    const first = asks.claim("s1", "f1");
    expect(first).toBeInstanceOf(AbortController);
    expect(asks.claim("s1", "f1")).toBeUndefined();

    expect(asks.claim("s2", "f1")).toBeInstanceOf(AbortController);
  });

  it("还挂在这一片里的不中止；不在了的中止并忘掉", () => {
    const asks = new FormAsks();
    const kept = asks.claim("s1", "f1")!;
    const gone = asks.claim("s1", "f2")!;

    asks.retain("s1", ["f1"]);
    expect(kept.signal.aborted).toBe(false);
    expect(gone.signal.aborted).toBe(true);

    expect(asks.claim("s1", "f2")).toBeInstanceOf(AbortController);
  });

  it("这一段收场：挂在它上面的那几问一起中止，别的会话不受影响", () => {
    const asks = new FormAsks();
    const mine = asks.claim("s1", "f1")!;
    const other = asks.claim("s2", "f1")!;

    asks.forget("s1");
    expect(mine.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
    expect(asks.claim("s1", "f1")).toBeInstanceOf(AbortController);
  });

  it("这一条连接关了：全部收掉", () => {
    const asks = new FormAsks();
    const one = asks.claim("s1", "f1")!;
    const two = asks.claim("s2", "f9")!;

    asks.clear();
    expect(one.signal.aborted).toBe(true);
    expect(two.signal.aborted).toBe(true);
  });
});

interface Wire {
  readonly stream: Stream;
  readonly seen: readonly AnyMessage[];
  send(message: AnyMessage): void;

  until<T>(pick: (message: AnyMessage) => T | undefined, what: string): Promise<T>;
  close(): Promise<void>;

  served?: Promise<void>;
}

const wires: Wire[] = [];

function wireUp(): Wire {
  const into = new TransformStream<AnyMessage, AnyMessage>();
  const out = new TransformStream<AnyMessage, AnyMessage>();
  const writer = into.writable.getWriter();
  const reader = out.readable.getReader();
  const seen: AnyMessage[] = [];
  void (async () => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      seen.push(chunk.value);
    }
  })().catch(() => undefined);

  const wire: Wire = {
    stream: { writable: out.writable, readable: into.readable },
    seen,
    send: (message) => void writer.write(message),
    async until<T>(pick: (message: AnyMessage) => T | undefined, what: string): Promise<T> {
      let hit: T | undefined;
      await until(() => {
        hit = seen.map(pick).find((one) => one !== undefined);
        return hit !== undefined;
      }, what);
      return hit as T;
    },
    close: async () => {
      await writer.close().catch(() => undefined);
    },
  };
  wires.push(wire);
  return wire;
}

function methodOf(message: AnyMessage): string | undefined {
  const method = (message as { method?: unknown }).method;
  return typeof method === "string" ? method : undefined;
}

function partOf<T>(message: AnyMessage, key: string): T | undefined {
  return (message as Record<string, unknown>)[key] as T | undefined;
}

function requestIdOf(message: AnyMessage): string | number {
  const id = partOf<unknown>(message, "id");
  if (typeof id !== "string" && typeof id !== "number") {
    throw new Error(`那一帧上没有可用的 id：${JSON.stringify(message)}`);
  }
  return id;
}

function fakeHost(forms: readonly FormRequest[]) {
  const answers: { formId: string; answer: unknown }[] = [];
  const mutates: string[] = [];
  let pushFrame: ((frame: unknown) => void) | undefined;
  let endStream: ((end: HostStreamEnd) => void) | undefined;
  let ended = false;
  const stream: HostStream = {
    settled: Promise.resolve(),
    get ended() {
      return ended;
    },
    stop() {
      ended = true;
    },
  };

  const services = {
    versions: { host: "1.0.0-test", sdk: "0.0.0-test", core: "0.0.0-test" },
    sessions: {
      async listViews(): Promise<unknown[]> {
        return [];
      },
      async viewOf(sessionId: string): Promise<unknown> {
        throw new Error(`这一架里没有这一段会话：${sessionId}`);
      },
      watchRows: () => () => undefined,
      async resume(sessionId: string) {
        mutates.push("resume");
        return { id: sessionId };
      },
      async close(sessionId: string) {
        mutates.push("close");
        return undefined;
      },
      async watch(
        sessionId: string,
        onFrame: (frame: unknown) => void,
        onEnd: (end: HostStreamEnd) => void,
      ): Promise<HostStream> {
        pushFrame = onFrame;
        endStream = onEnd;

        queueMicrotask(() =>
          onFrame({ sessionId, update: { sessionUpdate: "state_update", state: "idle" } }),
        );
        return stream;
      },
    },
    workspaces: { list: (): unknown[] => [], ensure: (cwd: string) => ({ id: "w1", cwd }) },
    assets: { upload: async () => undefined, bytesOf: () => undefined },
    forms: {
      answer(formId: string, answer: unknown): unknown {
        mutates.push("answer");
        answers.push({ formId, answer });

        return forms.find((one) => one.id === formId) ?? null;
      },
    },
    textModels: (): readonly unknown[] => [],
  } as unknown as AcpServices;

  return {
    services,
    answers,
    mutates,
    push: (frame: unknown) => pushFrame?.(frame),
    end: (end: HostStreamEnd) => {
      ended = true;
      endStream?.(end);
    },
  };
}

async function connect(options: {
  capabilities?: Record<string, unknown>;
  forms: readonly FormRequest[];
}): Promise<{ wire: Wire; host: ReturnType<typeof fakeHost>; agent: AcpAgent }> {
  const host = fakeHost(options.forms);
  const wire = wireUp();
  const agent = new AcpAgent(host.services);
  wire.served = agent.serve(wire.stream);

  wire.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: 2,
      info: { name: "test-client", version: "0" },
      ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
    },
  });
  await wire.until(
    (message) => (partOf<number>(message, "id") === 1 ? true : undefined),
    "initialize 的答复",
  );

  wire.send({
    jsonrpc: "2.0",
    id: 2,
    method: "session/resume",
    params: { sessionId: "s1", cwd: "/tmp/project" },
  });
  await wire.until(
    (message) => (partOf<number>(message, "id") === 2 ? true : undefined),
    "session/resume 的答复",
  );
  return { wire, host, agent };
}

function formFrame(forms: readonly FormRequest[]): unknown {
  return { sessionId: "s1", update: { sessionUpdate: "_form", forms } };
}

let recorded: string[] = [];
let recording = true;

beforeAll(() => {
  vi.spyOn(stderrLog, "warn").mockImplementation((line: string) => {
    if (recording) recorded.push(line);
  });
});

beforeEach(() => {
  recorded = [];
  recording = true;
});

afterEach(async () => {
  recording = false;
  const closed = wires.splice(0);
  await Promise.all(closed.map((wire) => wire.close()));
  await Promise.all(closed.map((wire) => wire.served));
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe("接线：一片 _form 进来之后线上发生了什么", () => {
  it("没广告表单能力：这一层自己答 cancel，线上一个 elicitation/create 都没有", async () => {
    const form = handoffForm();
    const { wire, host } = await connect({
      capabilities: { elicitation: { url: {} } },
      forms: [form],
    });

    host.push(formFrame([form]));
    await until(() => host.answers.length === 1, "宿主收到 form.answer");

    expect(host.answers[0]).toEqual({ formId: "f1", answer: { action: "cancel" } });

    await wire.until(
      (message) => (methodOf(message) === "session/update" ? true : undefined),
      "这一片转给了客户端",
    );
    expect(wire.seen.some((message) => methodOf(message) === "elicitation/create")).toBe(false);
  });

  it("广告了表单能力：发 elicitation/create，答复折成 form.answer 交给宿主，且在那一帧之后", async () => {
    const form = handoffForm();
    const { wire, host } = await connect({
      capabilities: { elicitation: { form: {} } },
      forms: [form],
    });

    host.push(formFrame([form]));
    const asked = await wire.until(
      (message) => (methodOf(message) === "elicitation/create" ? message : undefined),
      "对端收到一次 elicitation/create",
    );

    expect(asked).toMatchObject({
      method: "elicitation/create",
      params: {
        mode: "form",
        sessionId: "s1",
        message: form.message,
        requestedSchema: {
          type: "object",
          properties: {
            mode: {
              type: "string",
              title: "下一步",
              oneOf: [
                { const: "ask", title: "问我" },
                { const: "next", title: "接力" },
              ],
            },
          },
          required: ["mode"],
        },
      },
    });

    const order = wire.seen.map((message) => methodOf(message));
    expect(order.indexOf("session/update")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("session/update")).toBeLessThan(order.indexOf("elicitation/create"));

    wire.send({
      jsonrpc: "2.0",
      id: requestIdOf(asked),
      result: { action: "accept", content: { mode: "next" } },
    });
    await until(() => host.answers.length === 1, "宿主收到 form.answer");
    expect(host.answers[0]).toEqual({
      formId: "f1",
      answer: { action: "accept", content: { mode: "next" } },
    });
  });

  it("同一张表随帧重发：不再问第二个 elicitation/create", async () => {
    const form = handoffForm();
    const { wire, host } = await connect({
      capabilities: { elicitation: { form: {} } },
      forms: [form],
    });

    host.push(formFrame([form]));
    await wire.until(
      (message) => (methodOf(message) === "elicitation/create" ? true : undefined),
      "第一次提问",
    );

    host.push(formFrame([form]));
    host.push(formFrame([form]));
    host.push(formFrame([form]));
    await until(() => wire.seen.length >= 4, "三片重发都转了出去");

    expect(wire.seen.filter((message) => methodOf(message) === "elicitation/create")).toHaveLength(
      1,
    );
  });

  it("那一张表在等答复的时候没了：挂着的请求被 $/cancel_request 撤掉，后到的答复丢掉", async () => {
    const form = handoffForm();
    const { wire, host } = await connect({
      capabilities: { elicitation: { form: {} } },
      forms: [form],
    });

    host.push(formFrame([form]));
    const asked = await wire.until(
      (message) => (methodOf(message) === "elicitation/create" ? message : undefined),
      "对端收到一次 elicitation/create",
    );
    const askedId = requestIdOf(asked);

    host.push(formFrame([]));
    const cancelled = await wire.until(
      (message) => (methodOf(message) === "$/cancel_request" ? message : undefined),
      "对端收到 $/cancel_request",
    );
    expect(cancelled).toMatchObject({ params: { requestId: askedId } });

    wire.send({
      jsonrpc: "2.0",
      id: askedId,
      result: { action: "accept", content: { mode: "ask" } },
    });
    await until(() => wire.seen.length >= 4, "那一份迟到的答复也收下了");
    expect(host.answers).toHaveLength(0);
  });

  it("这一段的流收场：那一问被撤掉，状态不留在这一层", async () => {
    const form = handoffForm();
    const { wire, host } = await connect({
      capabilities: { elicitation: { form: {} } },
      forms: [form],
    });

    host.push(formFrame([form]));
    const asked = await wire.until(
      (message) => (methodOf(message) === "elicitation/create" ? message : undefined),
      "对端收到一次 elicitation/create",
    );
    const askedId = requestIdOf(asked);

    host.end({ kind: "completed" });
    const cancelled = await wire.until(
      (message) => (methodOf(message) === "$/cancel_request" ? message : undefined),
      "对端收到 $/cancel_request",
    );
    expect(cancelled).toMatchObject({ params: { requestId: askedId } });
  });

  it("session/close 关掉这一段：那一问同样被撤掉", async () => {
    const form = handoffForm();
    const { wire, host } = await connect({
      capabilities: { elicitation: { form: {} } },
      forms: [form],
    });

    host.push(formFrame([form]));
    const asked = await wire.until(
      (message) => (methodOf(message) === "elicitation/create" ? message : undefined),
      "对端收到一次 elicitation/create",
    );
    const askedId = requestIdOf(asked);

    wire.send({ jsonrpc: "2.0", id: 3, method: "session/close", params: { sessionId: "s1" } });
    const cancelled = await wire.until(
      (message) => (methodOf(message) === "$/cancel_request" ? message : undefined),
      "对端收到 $/cancel_request",
    );
    expect(cancelled).toMatchObject({ params: { requestId: askedId } });
    expect(host.mutates).toContain("close");
  });

  it("对端那一问失败（画不出这张表）：这一层把表答成 cancel，另记一行", async () => {
    const form = handoffForm();
    const { wire, host } = await connect({
      capabilities: { elicitation: { form: {} } },
      forms: [form],
    });

    host.push(formFrame([form]));
    const asked = await wire.until(
      (message) => (methodOf(message) === "elicitation/create" ? message : undefined),
      "对端收到一次 elicitation/create",
    );

    wire.send({
      jsonrpc: "2.0",
      id: requestIdOf(asked),
      error: { code: -32602, message: "cannot render this form" },
    });
    await until(() => host.answers.length === 1, "宿主收到 form.answer");
    expect(host.answers[0]).toEqual({ formId: "f1", answer: { action: "cancel" } });
    expect(recorded.some((line) => line.includes("cannot ask the client"))).toBe(true);
  });

  it("待答的表单还挂着时把连接关掉：serve() 在一个很短的上界内解开", async () => {
    const form = handoffForm();
    const { wire, host } = await connect({
      capabilities: { elicitation: { form: {} } },
      forms: [form],
    });
    host.push(formFrame([form]));
    await wire.until(
      (message) => (methodOf(message) === "elicitation/create" ? true : undefined),
      "对端收到一次 elicitation/create",
    );

    await wire.close();
    const served = wire.served;
    expect(served).toBeInstanceOf(Promise);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      served!.then(() => "served" as const),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), 2_000);
      }),
    ]);
    clearTimeout(timer);
    expect(outcome).toBe("served");
  });
});
