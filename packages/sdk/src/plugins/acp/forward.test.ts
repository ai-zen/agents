import type { AnyMessage, Stream } from "@agentclientprotocol/sdk/experimental/v2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { frameFeed, until } from "../../../test/bed.js";
import { HostError } from "../../app/errors.js";
import { stderrLog } from "../../app/ports.js";
import { passThrough } from "../../app/translator/index.js";
import type { AcpServices } from "./services.js";
import { AcpAgent } from "./agent.js";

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

function updateOf(message: AnyMessage): Record<string, unknown> | undefined {
  const params = (message as { params?: unknown }).params;
  if (typeof params !== "object" || params === null) return undefined;
  const update = (params as Record<string, unknown>)["update"];
  return typeof update === "object" && update !== null
    ? (update as Record<string, unknown>)
    : undefined;
}

function contentOf(message: AnyMessage): unknown[] | undefined {
  const content = updateOf(message)?.["content"];
  return Array.isArray(content) ? content : undefined;
}

function rowOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "s1",
    session_id: "s1",
    workspace_id: "w1",
    name: "test session",
    name_source: "default",
    pinned: false,
    agent_id: "default",
    model_id: "model-a",
    reasoning_level: null,
    lineage: null,
    created_at: 1,
    updated_at: 1,
    ext: {},
    alive: true,
    queued: 0,
    handing_off: false,
    attended: false,
    ...overrides,
  };
}

const FAKE_MODELS: readonly Record<string, unknown>[] = [
  { id: "model-a", name: "Model A", reasoning_levels: ["low", "high"] },
  { id: "model-b", name: "Model B", reasoning_levels: [] },
];

interface FakeHostData {
  readonly session?: Record<string, unknown>;
  readonly models?: readonly Record<string, unknown>[];
}

function fakeHost(
  readAsset: (asset_id: string) => Promise<unknown>,
  uploadAsset: (input: { base64: string; mime: string }) => Promise<unknown> = async (input) => ({
    id: "asset-1",
    sha256: "0".repeat(64),
    mime: input.mime,
    size: 4,
    created_at: 1,
    width: 8,
    height: 6,
  }),

  readHistory: () => Promise<unknown> = async () => ({ messages: [] }),
  data: FakeHostData = {},
) {
  let row: Record<string, unknown> | undefined = data.session;

  const children = new Map<string, Record<string, unknown>>();

  let rowListener:
    ((change: { session_id: string; row: Record<string, unknown> | null }) => void) | undefined;

  const setModels: Record<string, unknown>[] = [];
  const asked: string[] = [];

  const pushed: Record<string, unknown>[] = [];

  const mutates: string[] = [];

  const renames: Record<string, unknown>[] = [];

  const created: Record<string, unknown>[] = [];
  const resumed: Record<string, unknown>[] = [];

  let endedWhenDeleted: boolean | undefined;
  let stream: ReturnType<typeof frameFeed> = frameFeed();

  const services = {
    versions: { host: "1.0.0-test", sdk: "0.0.0-test", core: "0.0.0-test" },
    sessions: {
      async listViews(): Promise<unknown[]> {
        return [...(row === undefined ? [] : [row]), ...children.values()];
      },
      async viewOf(session_id: string): Promise<unknown> {
        const child = children.get(session_id);
        if (child === undefined) {
          throw new HostError("session-missing", `认不出会话「${session_id}」：库上没有这一行`, {
            entity: "session",
            session_id,
          });
        }
        return child;
      },
      watchRows(
        listener: (change: { session_id: string; row: Record<string, unknown> | null }) => void,
      ): () => void {
        rowListener = listener;
        return () => {
          rowListener = undefined;
        };
      },
      async historyOf(): Promise<unknown[]> {
        const history = (await readHistory()) as { messages: unknown[] };
        return history.messages;
      },
      async createIn(workspace_id: string, input: Record<string, unknown>) {
        created.push({ workspace_id, ...input });
        return rowOf({ id: "s-new", session_id: "s-new", workspace_id });
      },
      async wake(session_id: string) {
        mutates.push("wake");
        return { id: session_id };
      },
      async resume(session_id: string, system_prompt?: string) {
        mutates.push("resume");
        resumed.push({ session_id, ...(system_prompt === undefined ? {} : { system_prompt }) });
        return { id: session_id };
      },
      async pushInto(session_id: string, input: Record<string, unknown>) {
        mutates.push("push");
        pushed.push({ session_id, ...input });

        return { session_id, message_id: "m1" };
      },
      async close(session_id: string) {
        mutates.push("close");
        return undefined;
      },
      async delete(session_id: string) {
        mutates.push("delete");
        endedWhenDeleted = stream.closed;
        return { messages: 2, assets: 1, inbox: 0, sessions: 1 };
      },
      rename(session_id: string, name: string) {
        mutates.push("rename");
        renames.push({ session_id, name });

        if (session_id !== "s1") {
          throw new HostError("session-missing", `会话「${session_id}」不在`, {
            entity: "session",
            session_id,
          });
        }
        const trimmed = name.trim();
        if (trimmed === "") {
          throw new HostError("input-invalid", `会话「${session_id}」改不了名字：给的名字是空的`, {
            entity: "session",
            session_id,
          });
        }
        return rowOf({ name: trimmed, name_source: "user", updated_at: 2 });
      },
      async cancel(session_id: string) {
        mutates.push("cancel");
        return undefined;
      },
      async setModel(session_id: string, input: Record<string, unknown>) {
        mutates.push("setModel");
        setModels.push({ session_id, ...input });

        row = {
          ...(row ?? rowOf({ id: session_id, session_id })),
          ...(input["model_id"] === undefined ? {} : { model_id: input["model_id"] }),
          reasoning_level:
            input["reasoning_level"] === undefined
              ? input["model_id"] === undefined
                ? (row?.reasoning_level ?? null)
                : null
              : input["reasoning_level"],
        };
        return row;
      },
      updatesOf(session_id: string): AsyncIterable<unknown> {
        stream = frameFeed();

        queueMicrotask(() =>
          stream.push({ session_id, update: { sessionUpdate: "state_update", state: "idle" } }),
        );
        return stream.iterable;
      },
    },
    workspaces: {
      list: (): unknown[] => [{ id: "w1", cwd: "/tmp/project", name: "project", created_at: 1 }],
      ensure: (cwd: string) => ({ id: "w1", cwd, name: "project", created_at: 1 }),
    },
    assets: {
      upload: (input: { base64: string; mime: string; session_id?: string }) => uploadAsset(input),
      bytesOf: async (asset_id: string): Promise<unknown> => {
        asked.push(asset_id);
        return await readAsset(asset_id);
      },
    },
    forms: { answer: () => undefined },
    text_models: (): readonly unknown[] => data.models ?? FAKE_MODELS,
    translator: passThrough,
    log: stderrLog,
  } as unknown as AcpServices;

  return {
    services,
    asked,
    pushed,
    mutates,
    renames,
    created,
    resumed,
    setModels,
    get endedWhenDeleted() {
      return endedWhenDeleted;
    },

    child(view: Record<string, unknown>): void {
      children.set(String(view["id"]), view);
      rowListener?.({ session_id: String(view["id"]), row: view });
    },

    childChanged(id: string, changes: Record<string, unknown>): void {
      const before = children.get(id);
      if (before === undefined) throw new Error(`这一架里没有这一段子会话：${id}`);
      const next = { ...before, ...changes };
      children.set(id, next);
      rowListener?.({ session_id: id, row: next });
    },

    childRemoved(id: string): void {
      children.delete(id);
      rowListener?.({ session_id: id, row: null });
    },
    push: (frame: unknown) => stream.push(frame),
    end: () => {
      stream.end();
    },
    get closed(): boolean {
      return stream.closed;
    },
  };
}

async function connect(
  readAsset: (asset_id: string) => Promise<unknown>,
  uploadAsset?: (input: { base64: string; mime: string }) => Promise<unknown>,
  options: {
    replayFrom?: unknown;
    history?: () => Promise<unknown>;
    awaitResume?: boolean;

    session?: Record<string, unknown>;
    models?: readonly Record<string, unknown>[];
  } = {},
) {
  const host = fakeHost(readAsset, uploadAsset, options.history, {
    ...(options.session === undefined ? {} : { session: options.session }),
    ...(options.models === undefined ? {} : { models: options.models }),
  });
  const wire = wireUp();
  const agent = new AcpAgent(host.services);
  wire.served = agent.serve(wire.stream);

  wire.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: 2, info: { name: "test-client", version: "0" } },
  });
  const initialized = await wire.until(
    (message) => ((message as { id?: unknown }).id === 1 ? message : undefined),
    "initialize 的答复",
  );
  wire.send({
    jsonrpc: "2.0",
    id: 2,
    method: "session/resume",
    params: {
      sessionId: "s1",
      cwd: "/tmp/project",
      ...(options.replayFrom === undefined ? {} : { replayFrom: options.replayFrom }),
    },
  });
  if (options.awaitResume === false) return { wire, host, initialized, resumed: undefined };
  const resumed = await wire.until(
    (message) => ((message as { id?: unknown }).id === 2 ? message : undefined),
    "session/resume 的答复",
  );
  return { wire, host, initialized, resumed };
}

function imageFrame(asset_id: string): unknown {
  return {
    session_id: "s1",
    update: {
      sessionUpdate: "agent_message",
      message: { id: "m1", content: [{ type: "asset", asset_id }] },
    },
  };
}

function chunkFrame(text: string): unknown {
  return {
    session_id: "s1",
    update: { sessionUpdate: "agent_message_chunk", message_id: "m1", text },
  };
}

function imageAt(seen: readonly AnyMessage[]): number {
  return seen.findIndex(
    (message) =>
      methodOf(message) === "session/update" &&
      contentOf(message)?.[0] !== undefined &&
      (contentOf(message)?.[0] as { type?: unknown }).type === "image",
  );
}

function messageAt(seen: readonly AnyMessage[]): number {
  return seen.findIndex(
    (message) =>
      methodOf(message) === "session/update" &&
      updateOf(message)?.["sessionUpdate"] === "agent_message",
  );
}

function toolUpdatesOf(seen: readonly AnyMessage[]): Record<string, unknown>[] {
  return seen
    .map(updateOf)
    .filter((update): update is Record<string, unknown> =>
      update === undefined ? false : update["sessionUpdate"] === "tool_call_update",
    );
}

function requestedFrame(toolCalls: readonly unknown[]): unknown {
  return {
    session_id: "s1",
    update: {
      sessionUpdate: "agent_message",
      message: { id: "m1", role: "assistant", content: "我读一下", tool_calls: toolCalls },
    },
  };
}

function toolFrame(overrides: Record<string, unknown> = {}): unknown {
  return {
    session_id: "s1",
    update: {
      sessionUpdate: "agent_message",
      message: {
        id: "m2",
        role: "tool",
        tool_call_id: "call-1",
        name: "read_file",
        status: "pending",
        content: "读出来的是这些",
        ...overrides,
      },
    },
  };
}

function chunkAt(seen: readonly AnyMessage[], text: string): number {
  return seen.findIndex((message) => {
    if (methodOf(message) !== "session/update") return false;
    const update = updateOf(message);
    if (update === undefined) return false;
    if (update["text"] === text) return true;
    const content = update["content"];
    return (
      typeof content === "object" &&
      content !== null &&
      (content as { type?: unknown }).type === "text" &&
      (content as { text?: unknown }).text === text
    );
  });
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

describe("转发那一串帧的先后", () => {
  it("取字节慢的那一帧带着图出去，后面那一帧等它发完才发", async () => {
    const { wire, host } = await connect(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { mime: "image/png", base64: "iVBORw0KGgo=" };
    });

    host.push(imageFrame("asset-7"));
    host.push(chunkFrame("后面那句话"));

    await until(
      () => imageAt(wire.seen) >= 0 && chunkAt(wire.seen, "后面那句话") >= 0,
      "两帧都发出去",
    );

    expect(contentOf(wire.seen[imageAt(wire.seen)]!)).toEqual([
      {
        type: "image",
        data: "iVBORw0KGgo=",
        mimeType: "image/png",
        _meta: { asset_id: "asset-7" },
      },
    ]);

    expect(imageAt(wire.seen)).toBeLessThan(chunkAt(wire.seen, "后面那句话"));

    expect(host.asked).toEqual(["asset-7"]);
  });

  it("素材已删（not-found）：那一帧照旧发出去，图退成占位，链上后面那帧也跟着到", async () => {
    const { wire, host } = await connect(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new HostError("asset-missing", "读不出素材「asset-gone」", {});
    });

    host.push(imageFrame("asset-gone"));
    host.push(chunkFrame("后面那句话"));

    await until(() => chunkAt(wire.seen, "后面那句话") >= 0, "链上后面那一帧到了");

    const at = messageAt(wire.seen);
    expect(at).toBeGreaterThanOrEqual(0);
    const blocks = contentOf(wire.seen[at]!) as { type: string; text?: string }[];
    expect(blocks[0]?.type).toBe("text");
    expect(blocks[0]?.text).toContain("asset-gone");
    expect(blocks[0]?.text).toContain("could not get");

    expect(at).toBeLessThan(chunkAt(wire.seen, "后面那句话"));

    expect(recorded.some((line) => line.includes("[acp] cannot read the bytes of asset"))).toBe(
      false,
    );
  });

  it("这一条查询没成（不是素材已删）：记一行，帧照旧发出去，链不断", async () => {
    const { wire, host } = await connect(async () => {
      throw new HostError("internal", "宿主这一条查询没成", {});
    });

    host.push(imageFrame("asset-7"));
    host.push(chunkFrame("后面那句话"));

    await until(() => chunkAt(wire.seen, "后面那句话") >= 0, "链上后面那一帧到了");

    expect(
      recorded.some((line) => line.includes('[acp] cannot read the bytes of asset "asset-7"')),
    ).toBe(true);
    const at = messageAt(wire.seen);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(contentOf(wire.seen[at]!)![0]).toMatchObject({ type: "text" });
  });

  it("这一段收场补发的那一片 unknown 也排在链上：在最后一帧之后", async () => {
    const { wire, host } = await connect(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { mime: "image/png", base64: "iVBORw0KGgo=" };
    });

    host.push(imageFrame("asset-7"));
    host.end();

    const unknownAt = () =>
      wire.seen.findIndex(
        (message) =>
          methodOf(message) === "session/update" && updateOf(message)?.["state"] === "unknown",
      );
    await until(() => imageAt(wire.seen) >= 0 && unknownAt() >= 0, "图那一帧与 unknown 都发出去");

    expect(imageAt(wire.seen)).toBeLessThan(unknownAt());
  });
});

describe("工具调用过 ACP 那几片", () => {
  it("带工具调用的整消息：那一条消息在前，那一次调用的 pending 在后", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(requestedFrame([{ id: "call-1", function: { name: "read_file" } }]));
    await until(() => toolUpdatesOf(wire.seen).length === 1, "调用那一片到了");

    expect(toolUpdatesOf(wire.seen)[0]).toEqual({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      name: "read_file",
      status: "pending",
    });
    const message = messageAt(wire.seen);
    const call = wire.seen.findIndex(
      (one) =>
        methodOf(one) === "session/update" &&
        updateOf(one)?.["sessionUpdate"] === "tool_call_update",
    );
    expect(message).toBeGreaterThanOrEqual(0);
    expect(message).toBeLessThan(call);
  });

  it("一次带工具调用的回合：pending → in_progress → 收尾带 content，中间那一帧不带正文", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(requestedFrame([{ id: "call-1", function: { name: "read_file" } }]));
    await until(() => toolUpdatesOf(wire.seen).length === 1, "pending 那一片到了");
    host.push(toolFrame());
    await until(() => toolUpdatesOf(wire.seen).length === 2, "in_progress 那一片到了");
    host.push(toolFrame({ status: "completed" }));
    await until(() => toolUpdatesOf(wire.seen).length === 3, "收尾那一片到了");

    const calls = toolUpdatesOf(wire.seen);
    expect(calls.map((one) => one["status"])).toEqual(["pending", "in_progress", "completed"]);
    expect(calls[1]?.["content"]).toBeUndefined();
    expect(calls[2]?.["content"]).toEqual([
      { type: "content", content: { type: "text", text: "读出来的是这些" } },
    ]);
  });

  it("整条消息反复 upsert：已经前进过的那一次不会被退回 pending，收尾的正文也不重发", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(requestedFrame([{ id: "call-1", function: { name: "read_file" } }]));
    await until(() => toolUpdatesOf(wire.seen).length === 1, "pending 那一片到了");
    host.push(toolFrame({ status: "completed" }));
    await until(() => toolUpdatesOf(wire.seen).length === 2, "收尾那一片到了");

    host.push(requestedFrame([{ id: "call-1", function: { name: "read_file" } }]));
    host.push(toolFrame({ status: "completed" }));

    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(toolUpdatesOf(wire.seen).map((one) => one["status"])).toEqual(["pending", "completed"]);

    expect(
      wire.seen.filter((one) => updateOf(one)?.["sessionUpdate"] === "agent_message"),
    ).toHaveLength(2);
  });
});

async function sendPrompt(wire: Wire, prompt: readonly unknown[]) {
  wire.send({
    jsonrpc: "2.0",
    id: 3,
    method: "session/prompt",
    params: { sessionId: "s1", prompt },
  });
  return await wire.until(
    (message) => ((message as { id?: unknown }).id === 3 ? message : undefined),
    "session/prompt 的答复",
  );
}

describe("入站：session/prompt 里的一张图", () => {
  it("initialize 的答复里广告了 prompt.image：不广告，规矩的客户端连贴图入口都不给", async () => {
    const { initialized } = await connect(async () => undefined);
    const result = (initialized as { result?: { capabilities?: Record<string, unknown> } }).result;
    expect(result?.capabilities).toMatchObject({ session: { prompt: { image: {} } } });
  });

  it("整句全是文字时照旧交回一句话", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await sendPrompt(wire, [{ type: "text", text: "一句话" }]);

    expect(reply).toMatchObject({ result: { messageId: "m1" } });
    expect(host.pushed).toEqual([{ session_id: "s1", content: "一句话" }]);
  });

  it("图先过 asset.upload（带上 sessionId），session.push 拿到的是一组内容段", async () => {
    const uploaded: { base64: string; mime: string; session_id?: string }[] = [];
    const { wire, host } = await connect(
      async () => undefined,
      async (input) => {
        uploaded.push(input as { base64: string; mime: string; session_id?: string });

        return {
          id: "asset-1",
          sha256: "0".repeat(64),
          mime: input.mime,
          size: 4,
          created_at: 1,
          width: 8,
          height: 6,
        };
      },
    );

    const reply = await sendPrompt(wire, [
      { type: "text", text: "看图" },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ]);

    expect(reply).toMatchObject({ result: { messageId: "m1" } });

    expect(uploaded).toEqual([{ base64: "iVBORw0KGgo=", mime: "image/png", session_id: "s1" }]);
    expect(host.pushed).toEqual([
      {
        session_id: "s1",
        content: [
          { type: "text", text: "看图" },
          { type: "asset", asset_id: "asset-1", mime_type: "image/png", width: 8, height: 6 },
        ],
      },
    ]);
  });

  it("图落不了域：这一条 prompt 按宿主的分类过线（-32602），一条都不投出去", async () => {
    const { wire, host } = await connect(
      async () => undefined,
      async () => {
        throw new HostError("asset-too-large", "一张最多 4194304 字节（4MB）", {});
      },
    );

    const reply = await sendPrompt(wire, [
      { type: "text", text: "看图" },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ]);

    expect(reply).toMatchObject({
      error: {
        code: -32602,
        data: { code: "asset-too-large" },
        message: "一张最多 4194304 字节（4MB）",
      },
    });

    expect(host.pushed).toEqual([]);
  });
});

function updateNames(wire: Wire): string[] {
  return wire.seen
    .map(updateOf)
    .filter((one): one is Record<string, unknown> => one !== undefined)
    .map((one) => String(one["sessionUpdate"]));
}

function completeCount(wire: Wire): number {
  return wire.seen.filter((one) => updateOf(one)?.["sessionUpdate"] === "replay_complete").length;
}

function historyOf(messages: readonly unknown[]): () => Promise<unknown> {
  return async () => ({ messages });
}

describe("session/resume 的历史重放（replayFrom）", () => {
  it("给了 { type: start }：历史逐条重放，末尾恰好一片 replay_complete，答复在它之后", async () => {
    const { wire, resumed } = await connect(async () => undefined, undefined, {
      replayFrom: { type: "start" },
      history: historyOf([
        { id: "m1", role: "user", content: "问一句" },
        { id: "m2", role: "assistant", content: "答一句" },
      ]),
    });

    const updates = wire.seen
      .map(updateOf)
      .filter((one): one is Record<string, unknown> => one !== undefined);

    expect(updates.map((one) => one["sessionUpdate"])).toEqual([
      "user_message",
      "agent_message",
      "replay_complete",
      "state_update",
    ]);
    expect(updates[0]).toEqual({
      sessionUpdate: "user_message",
      messageId: "m1",
      content: [{ type: "text", text: "问一句" }],
    });
    expect(updates[1]).toEqual({
      sessionUpdate: "agent_message",
      messageId: "m2",
      content: [{ type: "text", text: "答一句" }],
    });

    const completeAt = wire.seen.findIndex(
      (one) => updateOf(one)?.["sessionUpdate"] === "replay_complete",
    );
    const stateAt = wire.seen.findIndex(
      (one) => updateOf(one)?.["sessionUpdate"] === "state_update",
    );
    const replyAt = wire.seen.findIndex((one) => (one as { id?: unknown }).id === 2);
    expect(completeAt).toBeGreaterThan(1);
    expect(completeAt).toBeLessThan(replyAt);
    expect(stateAt).toBeGreaterThan(completeAt);
    expect(stateAt).toBeLessThan(replyAt);
    expect(resumed).toMatchObject({ result: {} });
  });

  it("不给 replayFrom：一条都不重放，也不发 replay_complete", async () => {
    const { wire } = await connect(async () => undefined, undefined, {
      history: historyOf([{ id: "m1", role: "user", content: "问一句" }]),
    });

    expect(completeCount(wire)).toBe(0);

    expect(updateNames(wire)).toEqual(["state_update"]);
  });

  it("给 null：同样不重放、不发 replay_complete", async () => {
    const { wire } = await connect(async () => undefined, undefined, {
      replayFrom: null,
      history: historyOf([{ id: "m1", role: "user", content: "问一句" }]),
    });

    expect(completeCount(wire)).toBe(0);
    expect(updateNames(wire)).toEqual(["state_update"]);
  });

  it("不给 replayFrom：答复之前必有一片这一段的当前状态（协议的 even without replay）", async () => {
    const { wire } = await connect(async () => undefined);

    const stateAt = wire.seen.findIndex(
      (one) => updateOf(one)?.["sessionUpdate"] === "state_update",
    );
    const replyAt = wire.seen.findIndex((one) => (one as { id?: unknown }).id === 2);

    expect(stateAt).toBeGreaterThan(-1);
    expect(stateAt).toBeLessThan(replyAt);
  });

  it("空重放也发 replay_complete，恰好一片", async () => {
    const { wire, resumed } = await connect(async () => undefined, undefined, {
      replayFrom: { type: "start" },
      history: historyOf([]),
    });

    expect(completeCount(wire)).toBe(1);
    expect(resumed).toMatchObject({ result: {} });
  });

  it("不认得的游标：答复 -32602，一片都不重放、也不发 replay_complete", async () => {
    const { wire, resumed } = await connect(async () => undefined, undefined, {
      replayFrom: { type: "_since-7" },
      history: historyOf([{ id: "m1", role: "user", content: "问一句" }]),
    });

    expect(resumed).toMatchObject({ error: { code: -32602 } });
    expect(completeCount(wire)).toBe(0);
    expect(wire.seen.some((one) => updateOf(one) !== undefined)).toBe(false);
  });

  it("读历史失败：整条 resume 失败，一片 replay_complete 都不发", async () => {
    const { wire, resumed } = await connect(async () => undefined, undefined, {
      replayFrom: { type: "start" },
      history: async () => {
        throw new HostError("internal", "读不出这个会话的历史", {});
      },
    });

    expect(resumed).toMatchObject({ error: { code: -32603, data: { code: "internal" } } });
    expect(completeCount(wire)).toBe(0);
  });

  it("重放期间来的实时片被扣住：它排在 replay_complete 之后", async () => {
    let reading: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });

    const { wire, host } = await connect(async () => undefined, undefined, {
      replayFrom: { type: "start" },
      awaitResume: false,
      history: async () => {
        reading();
        await gate;
        return { messages: [{ id: "m1", role: "user", content: "问一句" }] };
      },
    });

    await started;
    host.push(chunkFrame("实时那句话"));
    open();
    await wire.until(
      (message) => ((message as { id?: unknown }).id === 2 ? message : undefined),
      "session/resume 的答复",
    );

    const completeAt = wire.seen.findIndex(
      (one) => updateOf(one)?.["sessionUpdate"] === "replay_complete",
    );
    expect(completeAt).toBeGreaterThanOrEqual(0);

    expect(chunkAt(wire.seen, "实时那句话")).toBeGreaterThan(completeAt);
  });

  it("重放一条已经收尾的工具调用：pending 与收尾那一片都发得出去，收尾那一片带正文", async () => {
    const { wire } = await connect(async () => undefined, undefined, {
      replayFrom: { type: "start" },
      history: historyOf([
        {
          id: "m1",
          role: "assistant",
          content: "我读一下",
          tool_calls: [{ id: "call-1", function: { name: "read_file", arguments: "{" } }],
        },
        {
          id: "m2",
          role: "tool",
          tool_call_id: "call-1",
          name: "read_file",
          status: "completed",
          content: "读出来的是这些",
        },
      ]),
    });

    const calls = toolUpdatesOf(wire.seen);
    expect(calls.map((one) => one["status"])).toEqual(["pending", "completed"]);
    expect(calls[0]).toMatchObject({ toolCallId: "call-1", name: "read_file" });

    expect(calls[1]?.["content"]).toEqual([
      { type: "content", content: { type: "text", text: "读出来的是这些" } },
    ]);

    expect(completeCount(wire)).toBe(1);
  });

  it("同一段上先跑完一次调用、再带游标 resume 一次：历史里那条已收尾的调用照旧从头重放", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, {
      history: historyOf([
        {
          id: "m1",
          role: "assistant",
          content: "我读一下",
          tool_calls: [{ id: "call-1", function: { name: "read_file" } }],
        },
        {
          id: "m2",
          role: "tool",
          tool_call_id: "call-1",
          name: "read_file",
          status: "completed",
          content: "读出来的是这些",
        },
      ]),
    });

    host.push(requestedFrame([{ id: "call-1", function: { name: "read_file" } }]));
    await until(() => toolUpdatesOf(wire.seen).length === 1, "pending 那一片到了");
    host.push(toolFrame({ status: "completed" }));
    await until(() => toolUpdatesOf(wire.seen).length === 2, "收尾那一片到了");

    wire.send({
      jsonrpc: "2.0",
      id: 9,
      method: "session/resume",
      params: { sessionId: "s1", cwd: "/tmp/project", replayFrom: { type: "start" } },
    });
    await wire.until(
      (message) => ((message as { id?: unknown }).id === 9 ? message : undefined),
      "第二次 session/resume 的答复",
    );

    expect(toolUpdatesOf(wire.seen).map((one) => one["status"])).toEqual([
      "pending",
      "completed",
      "pending",
      "completed",
    ]);
  });
});

function noticeFrame(overrides: Record<string, unknown> = {}): unknown {
  return {
    session_id: "s1",
    update: {
      sessionUpdate: "_notice",
      notice: {
        id: "n1",
        level: "success",
        code: "handoff-done",
        session_id: "s1",
        message: "交接完了",
        duration_ms: null,
        created_at: 1,
        ...overrides,
      },
    },
  };
}

function sessionFrame(overrides: Record<string, unknown> = {}): unknown {
  return {
    session_id: "s1",
    update: {
      sessionUpdate: "_session",
      session: {
        session_id: "s1",
        name: "读配置那个会话",
        updated_at: 1_700_000_000_000,
        alive: true,
        ...overrides,
      },
    },
  };
}

function usageMessageFrame(
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cached_tokens?: number;
  } = {
    prompt_tokens: 1234,
    completion_tokens: 56,
    total_tokens: 1290,
  },
): unknown {
  return {
    session_id: "s1",
    update: {
      sessionUpdate: "agent_message",
      message: { id: "m1", role: "assistant", content: "答一句", usage },
    },
  };
}

function turnEndedFrame(stopReason = "end_turn"): unknown {
  return { session_id: "s1", update: { sessionUpdate: "state_update", state: "idle", stopReason } };
}

const MODELS_WITH_WINDOW: readonly Record<string, unknown>[] = [
  {
    id: "model-a",
    name: "Model A",
    reasoning_levels: ["low", "high"],
    context_window: 200000,
  },
  { id: "model-b", name: "Model B", reasoning_levels: [] },
];

function updatesNamed(wire: Wire, name: string): Record<string, unknown>[] {
  return wire.seen
    .map(updateOf)
    .filter((one): one is Record<string, unknown> => one?.["sessionUpdate"] === name);
}

describe("usage_update：一轮结束时报一次上下文用量", () => {
  it("一轮结束收到一片：`used` 是那次请求的 `prompt_tokens`、`size` 是模型的 context_window、`cost` 不出现", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, {
      session: rowOf(),
      models: MODELS_WITH_WINDOW,
    });

    host.push(
      usageMessageFrame({
        prompt_tokens: 1234,
        completion_tokens: 56,
        total_tokens: 1290,

        cached_tokens: 1000,
      }),
    );
    host.push(turnEndedFrame());
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    const usage = updatesNamed(wire, "usage_update");
    expect(usage).toEqual([{ sessionUpdate: "usage_update", used: 1234, size: 200000 }]);

    expect(usage[0]).not.toHaveProperty("cost");

    const idleAt = wire.seen.findIndex(
      (one) =>
        updateOf(one)?.["sessionUpdate"] === "state_update" && updateOf(one)?.["state"] === "idle",
    );
    const usageAt = wire.seen.findIndex(
      (one) => updateOf(one)?.["sessionUpdate"] === "usage_update",
    );
    expect(usageAt).toBeGreaterThan(idleAt);
  });

  it("模型没有声明 context_window：`size` 不出现，`used` 照发", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(usageMessageFrame());
    host.push(turnEndedFrame());
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "usage_update")).toEqual([
      { sessionUpdate: "usage_update", used: 1234 },
    ]);
  });

  it("订阅挂上来的那一片 `idle` 快照（没有 stopReason）不发 `usage_update`", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, {
      models: MODELS_WITH_WINDOW,
    });

    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "usage_update")).toEqual([]);
  });

  it("两轮之间 `prompt_tokens` 与模型都没动：同一份不再发第二片", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, {
      session: rowOf(),
      models: MODELS_WITH_WINDOW,
    });

    host.push(usageMessageFrame());
    host.push(turnEndedFrame());
    host.push(chunkFrame("一"));
    await until(() => chunkAt(wire.seen, "一") >= 0, "第一轮完了");

    host.push(usageMessageFrame());
    host.push(turnEndedFrame());
    host.push(chunkFrame("二"));
    await until(() => chunkAt(wire.seen, "二") >= 0, "第二轮完了");

    expect(updatesNamed(wire, "usage_update")).toHaveLength(1);
  });
});

function childView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return rowOf({
    id: "s-child",
    session_id: "s-child",
    name: "整理需求",
    lineage: "s1",
    alive: true,
    state: "working",
    ...overrides,
  });
}

describe("subagent_update：这一段的子会话（`lineage` 指着这一段的那些行）", () => {
  it("子会话出现：收到一条 `subagent_update`（id / title / cwd / state=running），父会话的工具调用照旧", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(requestedFrame([{ id: "call-1", function: { name: "create_session" } }]));
    host.child(childView());
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "subagent_update")).toEqual([
      {
        sessionUpdate: "subagent_update",
        sessionId: "s-child",
        title: "整理需求",
        cwd: "/tmp/project",
        state: { state: "running" },
      },
    ]);

    expect(toolUpdatesOf(wire.seen).map((one) => one["toolCallId"])).toEqual(["call-1"]);
  });

  it("子会话收场（idle）再被删掉（state: null）：同 id 跟着两条", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.child(childView());
    host.push(chunkFrame("一"));
    await until(() => chunkAt(wire.seen, "一") >= 0, "出现那条消息到了");

    host.childChanged("s-child", { state: "idle" });
    host.push(chunkFrame("二"));
    await until(() => chunkAt(wire.seen, "二") >= 0, "idle 那条消息到了");

    host.childRemoved("s-child");
    host.push(chunkFrame("三"));
    await until(() => chunkAt(wire.seen, "三") >= 0, "删了那条消息到了");

    const updates = updatesNamed(wire, "subagent_update");
    expect(updates.map((one) => one["sessionId"])).toEqual(["s-child", "s-child", "s-child"]);
    expect(updates.map((one) => one["state"])).toEqual([
      { state: "running" },
      { state: "idle" },
      null,
    ]);
  });

  it("子会话没有活物（没唤醒 / 被关掉）：`state` 报 unknown", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.child(childView({ alive: false, state: undefined }));
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "subagent_update")).toEqual([
      {
        sessionUpdate: "subagent_update",
        sessionId: "s-child",
        title: "整理需求",
        cwd: "/tmp/project",
        state: { state: "unknown" },
      },
    ]);
  });

  it("不是这一段的子会话（`lineage` 是别的 id / `null`）：一条都不报", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.child(childView({ id: "s-other", session_id: "s-other", lineage: "s9" }));
    host.child(childView({ id: "s-root", session_id: "s-root", lineage: null }));
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "subagent_update")).toEqual([]);
  });

  it("同一份子会话状态重叫一声：逐格相同不再报第二片", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.child(childView());
    host.push(chunkFrame("一"));
    await until(() => chunkAt(wire.seen, "一") >= 0, "出现那条消息到了");

    host.childChanged("s-child", { updated_at: 99 });
    host.push(chunkFrame("二"));
    await until(() => chunkAt(wire.seen, "二") >= 0, "第二声过完了");

    expect(updatesNamed(wire, "subagent_update")).toHaveLength(1);
  });
});

describe("D7 那两片标准变体在线上", () => {
  it("`_notice` 那一片：客户端收到的是标准 `notice`，`_notice` 一片都不发", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(noticeFrame());
    await until(() => updatesNamed(wire, "notice").length === 1, "notice 到了");

    expect(updatesNamed(wire, "notice")[0]).toEqual({
      sessionUpdate: "notice",
      severity: "info",
      title: "交接完了",
      _meta: { code: "handoff-done", noticeId: "n1" },
    });
    expect(updatesNamed(wire, "_notice")).toEqual([]);
  });

  it("同一份 `_session` 重发：私有的 `_session` 不发，`session_info_update` 只发一片", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(sessionFrame());
    host.push(sessionFrame());

    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "_session")).toEqual([]);
    expect(updatesNamed(wire, "session_info_update")).toHaveLength(1);
    expect(updatesNamed(wire, "session_info_update")[0]).toEqual({
      sessionUpdate: "session_info_update",
      title: "读配置那个会话",
      updatedAt: "2023-11-14T22:13:20.000Z",
    });
  });

  it("标题改了才再发一片 `session_info_update`", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(sessionFrame());
    host.push(chunkFrame("一"));
    await until(() => chunkAt(wire.seen, "一") >= 0, "第一片过完了");
    host.push(sessionFrame({ name: "换了名字" }));
    host.push(chunkFrame("二"));
    await until(() => chunkAt(wire.seen, "二") >= 0, "第二片过完了");

    const infos = updatesNamed(wire, "session_info_update");
    expect(infos).toHaveLength(2);
    expect(infos[1]).toMatchObject({ title: "换了名字" });
  });

  it("这一段收场：那一格记录随流清掉，同一行再来时照发", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(sessionFrame());
    await until(() => updatesNamed(wire, "session_info_update").length === 1, "第一片到了");
    host.end();

    host.push(sessionFrame());
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "session_info_update")).toHaveLength(2);
  });
});

async function request(wire: Wire, id: number, method: string, params: unknown) {
  wire.send({ jsonrpc: "2.0", id, method, params });
  return await wire.until(
    (message) => ((message as { id?: unknown }).id === id ? message : undefined),
    `${method} 的答复`,
  );
}

describe("session/delete 与 session/set_title", () => {
  it("initialize 的广告里多了 delete 与 title 两格（图那一格照旧在）", async () => {
    const { initialized } = await connect(async () => undefined);
    const result = (initialized as { result?: { capabilities?: Record<string, unknown> } }).result;
    expect(result?.capabilities).toMatchObject({
      session: { prompt: { image: {} }, delete: {}, title: {} },
    });
  });

  it("session/delete：叫上 Sessions.delete，答复是空的，这一段的流先退了", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/delete", { sessionId: "s1" });

    expect(reply).toMatchObject({ result: {} });
    expect(host.mutates).toEqual(["resume", "delete"]);

    expect(host.endedWhenDeleted).toBe(true);
    expect(host.closed).toBe(true);
  });

  it("session/delete：这一段在本地那几笔账也一并收了", async () => {
    const { wire, host } = await connect(async () => undefined);
    host.push(sessionFrame());
    await until(() => updatesNamed(wire, "session_info_update").length === 1, "元数据到了");

    await request(wire, 5, "session/delete", { sessionId: "s1" });

    await request(wire, 6, "session/resume", { sessionId: "s1", cwd: "/tmp/project" });
    host.push(sessionFrame());
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "session_info_update")).toHaveLength(2);
  });

  it("session/delete：链上还在途的那几片不再发（对端已经把这一段丢了）", async () => {
    const { wire, host } = await connect(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { mime: "image/png", base64: "iVBORw0KGgo=" };
    });

    host.push(imageFrame("asset-7"));
    const reply = await request(wire, 5, "session/delete", { sessionId: "s1" });
    expect(reply).toMatchObject({ result: {} });

    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(messageAt(wire.seen)).toBe(-1);
  });

  it("session/set_title：叫上 Sessions.rename，答复里是宿主存下来的那个名字", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/set_title", {
      sessionId: "s1",
      title: "  新的名字  ",
    });

    expect(reply).toMatchObject({ result: { title: "新的名字" } });

    expect(host.renames).toEqual([{ session_id: "s1", name: "  新的名字  " }]);
  });

  it("空标题：落 -32602，而且是宿主那一条判的（这一层不另判一遍）", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/set_title", { sessionId: "s1", title: "   " });

    expect(reply).toMatchObject({
      error: { code: -32602, data: { code: "input-invalid" } },
    });
    expect(host.renames).toHaveLength(1);
  });

  it("不存在的会话：落 -32002，带上那一段的 id", async () => {
    const { wire } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/set_title", {
      sessionId: "s9",
      title: "新的名字",
    });

    expect(reply).toMatchObject({
      error: { code: -32002, data: { code: "session-missing", session_id: "s9" } },
    });
  });
});

describe("接不了的会话入参：明拒，不假装支持", () => {
  it("session/new 带 additionalDirectories：-32602，一段会话都没建", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/new", {
      cwd: "/tmp/project",
      additionalDirectories: ["/tmp/other"],
    });

    expect(reply).toMatchObject({ error: { code: -32602 } });

    expect(host.mutates).toEqual(["resume"]);
  });

  it("session/resume 带 additionalDirectories：同样 -32602，没走宿主", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/resume", {
      sessionId: "s1",
      cwd: "/tmp/project",
      additionalDirectories: ["/tmp/other"],
    });

    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(host.mutates).toEqual(["resume"]);
  });

  it("session/resume 带 mcp_servers：同样 -32602，没走宿主", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/resume", {
      sessionId: "s1",
      cwd: "/tmp/project",
      mcpServers: [{ type: "stdio", name: "demo", command: "/usr/bin/demo", args: [], env: [] }],
    });

    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(host.mutates).toEqual(["resume"]);
  });
});

function sessionCapabilities(initialized: AnyMessage): Record<string, unknown> {
  const result = (
    initialized as {
      result?: { capabilities?: { session?: Record<string, unknown> } };
    }
  ).result;
  return result?.capabilities?.session ?? {};
}

describe("session/new 与 session/resume 的 system_prompt（D9）", () => {
  it("initialize 广告 system_prompt = {}：{} 说的就是只收 append 那一档，没有 override", async () => {
    const { initialized } = await connect(async () => undefined);

    const session = sessionCapabilities(initialized);
    expect(session["systemPrompt"]).toEqual({});
  });

  it("session/new 带 text 块：折成一句话交给宿主，答复里是那一段的 id", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/new", {
      cwd: "/tmp/project",
      systemPrompt: {
        mode: "append",

        content: [
          { type: "text", text: "Always answer " },
          { type: "text", text: "in one short sentence." },
        ],
      },
    });

    expect(reply).toMatchObject({ result: { sessionId: "s-new" } });
    expect(host.created).toEqual([
      { workspace_id: "w1", system_prompt: "Always answer in one short sentence." },
    ]);
  });

  it("session/resume 带 text 块：那一格交给宿主；这一层不比历史、也不判那一台模型", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/resume", {
      sessionId: "s1",
      cwd: "/tmp/project",
      systemPrompt: { mode: "append", content: [{ type: "text", text: "Answer briefly." }] },
    });

    expect(reply).toMatchObject({ result: {} });
    expect(host.resumed.at(-1)).toEqual({ session_id: "s1", system_prompt: "Answer briefly." });
  });

  it("mode 是 override：-32602，宿主一个字节都没收到（那一档我们没广告）", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/new", {
      cwd: "/tmp/project",
      systemPrompt: { mode: "override", content: [{ type: "text", text: "Anything." }] },
    });

    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(host.created).toEqual([]);
    expect(host.mutates).toEqual(["resume"]);
  });

  it("不认得的 mode：同样 -32602（不当 append 收）", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/resume", {
      sessionId: "s1",
      cwd: "/tmp/project",
      systemPrompt: { mode: "prepend", content: [{ type: "text", text: "Anything." }] },
    });

    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(host.resumed).toHaveLength(1);
  });

  it("content 是空数组：-32602，没走宿主", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/new", {
      cwd: "/tmp/project",
      systemPrompt: { mode: "append", content: [] },
    });

    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(host.created).toEqual([]);
  });

  it("content 里有不是 text 的块：-32602（我们只广告了 text）", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/new", {
      cwd: "/tmp/project",
      systemPrompt: {
        mode: "append",
        content: [
          { type: "text", text: "Answer briefly." },
          { type: "image", data: "AAAA", mimeType: "image/png" },
        ],
      },
    });

    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(host.created).toEqual([]);
  });
});

function configOptionsIn(message: unknown): Record<string, unknown>[] {
  const result = (message as { result?: { configOptions?: unknown } }).result;
  const table = result?.configOptions;
  if (!Array.isArray(table)) throw new Error("这一份答复里没有 configOptions 那个字段");
  return table as Record<string, unknown>[];
}

function configOptionOf(
  table: readonly Record<string, unknown>[],
  configId: string,
): Record<string, unknown> | undefined {
  return table.find((one) => one["configId"] === configId);
}

function configValuesOf(option: Record<string, unknown> | undefined): string[] {
  const options = option?.["options"];
  return Array.isArray(options) ? (options as { value: string }[]).map((one) => one.value) : [];
}

describe("configOptions：换模型与换思考档（D10）", () => {
  it("initialize 不广告 configOptions（那一格是按会话给的，不是能力位）", async () => {
    const { initialized } = await connect(async () => undefined);

    const result = (initialized as { result?: { capabilities?: Record<string, unknown> } }).result;
    expect(result?.capabilities).not.toHaveProperty("configOptions");
  });

  it("session/new 的答复带整张表：两个下拉，当前值是建出来那一行上的那两格", async () => {
    const { wire } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/new", { cwd: "/tmp/project" });

    const table = configOptionsIn(reply);
    expect(table.map((one) => one["configId"])).toEqual(["model", "thinking"]);
    expect(configOptionOf(table, "model")).toMatchObject({ currentValue: "model-a" });
    expect(configOptionOf(table, "thinking")).toMatchObject({ currentValue: "default" });
    expect(configValuesOf(configOptionOf(table, "thinking"))).toEqual(["default", "low", "high"]);
  });

  it("session/resume 的答复也带整张表（行上那两格就是当前值）", async () => {
    const { resumed } = await connect(async () => undefined, undefined, {
      session: rowOf({ model_id: "model-a", reasoning_level: "low" }),
    });

    const table = configOptionsIn(resumed);
    expect(configOptionOf(table, "model")).toMatchObject({ currentValue: "model-a" });
    expect(configOptionOf(table, "thinking")).toMatchObject({ currentValue: "low" });
  });

  it("session/set_config_option 换模型：交宿主 session.setModel，答复是换完之后那张整表", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, { session: rowOf() });

    const reply = await request(wire, 5, "session/set_config_option", {
      sessionId: "s1",
      configId: "model",
      type: "id",
      value: "model-b",
    });

    expect(host.setModels).toEqual([{ session_id: "s1", model_id: "model-b" }]);
    const table = configOptionsIn(reply);
    expect(configOptionOf(table, "model")).toMatchObject({ currentValue: "model-b" });

    expect(configValuesOf(configOptionOf(table, "thinking"))).toEqual(["default"]);
  });

  it("session/set_config_option 换思考档：交宿主 reasoning_level，答复里那张表的当前值跟着变", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, { session: rowOf() });

    const reply = await request(wire, 5, "session/set_config_option", {
      sessionId: "s1",
      configId: "thinking",
      type: "id",
      value: "low",
    });

    expect(host.setModels).toEqual([{ session_id: "s1", reasoning_level: "low" }]);
    expect(configOptionOf(configOptionsIn(reply), "thinking")).toMatchObject({
      currentValue: "low",
    });
  });

  it("选回「跟随定义」：交给宿主的是 reasoning_level: null（行上那一格清掉）", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, {
      session: rowOf({ reasoning_level: "low" }),
    });

    const reply = await request(wire, 5, "session/set_config_option", {
      sessionId: "s1",
      configId: "thinking",
      type: "id",
      value: "default",
    });

    expect(host.setModels).toEqual([{ session_id: "s1", reasoning_level: null }]);
    expect(configOptionOf(configOptionsIn(reply), "thinking")).toMatchObject({
      currentValue: "default",
    });
  });

  it("不认得的 configId：-32602，宿主一次都没被叫（配置一个字节没动）", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, { session: rowOf() });

    const reply = await request(wire, 5, "session/set_config_option", {
      sessionId: "s1",
      configId: "speed",
      type: "id",
      value: "fast",
    });

    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(host.setModels).toEqual([]);
  });

  it("boolean 那一支的 value：-32602，宿主没被叫（我们不摆开关）", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, { session: rowOf() });

    const reply = await request(wire, 5, "session/set_config_option", {
      sessionId: "s1",
      configId: "thinking",
      type: "boolean",
      value: true,
    });

    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(host.setModels).toEqual([]);
  });

  it("别处换了模型：`_session` 那一行变了就补一片 config_option_update（整份表），同一份重发不再补", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, { session: rowOf() });

    host.push(sessionFrame({ model_id: "model-b", reasoning_level: null }));
    await until(() => updatesNamed(wire, "config_option_update").length === 1, "那一整张表到了");

    const table = updatesNamed(wire, "config_option_update")[0]!["configOptions"] as Record<
      string,
      unknown
    >[];
    expect(configOptionOf(table, "model")).toMatchObject({ currentValue: "model-b" });
    expect(configValuesOf(configOptionOf(table, "thinking"))).toEqual(["default"]);

    host.push(sessionFrame({ model_id: "model-b", reasoning_level: null }));
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");
    expect(updatesNamed(wire, "config_option_update")).toHaveLength(1);
  });
});
