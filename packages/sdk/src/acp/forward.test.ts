/**
 * 素材这一进一出的接线：出站那串帧的先后（折算要现取素材字节，于是 `forward` 是一条按连接串起来
 * 的链），以及入站一张图（`session/prompt` 的 image 块进 `asset.upload`、`session.push` 拿到的是
 * 一组内容段）。
 *
 * 为什么非钉住不可：一帧折多久取决于那一次查询，两帧各自 `await` 各自的、谁也不等谁，线上就是
 * 按谁先回来排的。两条消息的 upsert 换个次序，客户端那边拼出来的是另一条话（后到的那一片把正文
 * 整份换掉），而这一侧一句日志都不打。入站那一条同様：图落域失败如果碎掉退回成「只发文字」，
 * 这一条还答成功，而用户贴的那张图已经没了。这几条用例用假宿主 ＋ 内存里的那一条 ACP 流（与
 * `forms.test.ts` 同一个台面）：把 `asset.get` 拖慢 40ms 之后再看线上的次序，入站那两条看的是
 * 宿主那两条过程实际收到的入参。
 */
import type { AnyMessage, Stream } from "@agentclientprotocol/sdk/experimental/v2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { until } from "../../test/bed.js";
import { stderrLog } from "../app/ports.js";
import { HostFailure } from "../server-client/failures.js";
import type { HostStream, HostStreamEnd } from "../link/stream.js";
import type { AcpServices } from "./services.js";
import { AcpAgent } from "./agent.js";

interface Wire {
  readonly stream: Stream;
  readonly seen: readonly AnyMessage[];
  send(message: AnyMessage): void;
  until<T>(pick: (message: AnyMessage) => T | undefined, what: string): Promise<T>;
  close(): Promise<void>;
  /** 这条连接上的 `serve()`：连接断开、`close()` 跑完、这一层自己起的账落定之后才解开 */
  served?: Promise<void>;
}

const wires: Wire[] = [];

/** 内存里的那一条 ACP 流：用例这一侧往 `send` 写一帧，对端写出来的每一帧落在 `seen` 里 */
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

/** 一条 `session/update` 里那一片更新本身（`params.update`） */
function updateOf(message: AnyMessage): Record<string, unknown> | undefined {
  const params = (message as { params?: unknown }).params;
  if (typeof params !== "object" || params === null) return undefined;
  const update = (params as Record<string, unknown>)["update"];
  return typeof update === "object" && update !== null
    ? (update as Record<string, unknown>)
    : undefined;
}

/** 线上那一条 `session/update` 里的正文块（不是正文那两条变体的交回 `undefined`） */
function contentOf(message: AnyMessage): unknown[] | undefined {
  const content = updateOf(message)?.["content"];
  return Array.isArray(content) ? content : undefined;
}

/**
 * 假宿主那两张清单（`session.list` 与 `models.text.list`）：默认没有会话、两台模型
 * （一台声明了档位、一台一档都没声明 —— `configOptions` 那两条路都要有）。
 *
 * 一行的格与真宿主那一份同形（`session/list` 的出参是视图，`session.create` / `session.setModel`
 * 的出参是行）：两条路要的头几格都在同一份里。
 */
function rowOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "s1",
    sessionId: "s1",
    workspaceId: "w1",
    name: "test session",
    nameSource: "default",
    pinned: false,
    agentId: "default",
    modelId: "model-a",
    thinkingLevel: null,
    lineage: null,
    createdAt: 1,
    updatedAt: 1,
    ext: {},
    alive: true,
    queued: 0,
    handingOff: false,
    ...overrides,
  };
}

/** 假宿主的模型清单：一台有思考档（`low` / `high`）、一台一档都没声明 */
const FAKE_MODELS: readonly Record<string, unknown>[] = [
  { id: "model-a", name: "Model A", reasoningLevels: ["low", "high"] },
  { id: "model-b", name: "Model B", reasoningLevels: [] },
];

/** 假宿主里那几份东西：这一段的一行（不给就没这一段）与模型清单 */
interface FakeHostData {
  readonly session?: Record<string, unknown>;
  readonly models?: readonly Record<string, unknown>[];
}

/**
 * 假宿主：只答这一段路要用到的那几格服务（`./services.js` 的 `AcpServices`）。
 * `readAsset` 由用例给：它要拖慢、要拒、要交回一份字节，都是用例说了算。
 *
 * 假的是**服务**，不是「按过程名路由的那张表」：ACP 那一层调的是域自己的那几个方法，这里记的也是
 * 那几次调用（`renames` / `pushed` / `setModels` ……）真实收到的入参。
 */
function fakeHost(
  readAsset: (assetId: string) => Promise<unknown>,
  uploadAsset: (input: { base64: string; mime: string }) => Promise<unknown> = async (input) => ({
    id: "asset-1",
    sha256: "0".repeat(64),
    mime: input.mime,
    size: 4,
    createdAt: 1,
    width: 8,
    height: 6,
  }),
  /** `Sessions.historyOf` 那一问的答案：默认这一段的库是空的 */
  readHistory: () => Promise<unknown> = async () => ({ messages: [] }),
  data: FakeHostData = {},
) {
  /** 这一段此刻那一行（`Sessions.setModel` 改的就是它）：不给就没这一段 */
  let row: Record<string, unknown> | undefined = data.session;
  /** 这一段名下的子会话（`lineage === "s1"` 的那几段）：按 id 记着，`viewOf` 与 `watchRows` 都认它 */
  const children = new Map<string, Record<string, unknown>>();
  /** `Sessions.watchRows` 挂上的那个听众：`child` / `childChanged` / `childRemoved` 那三处叫它 */
  let rowListener:
    | ((change: { sessionId: string; row: Record<string, unknown> | null }) => void)
    | undefined;
  /** 递给 `Sessions.setModel` 的那几份入参（换模型、换思考档那一笔要看的） */
  const setModels: Record<string, unknown>[] = [];
  const asked: string[] = [];
  /** 递给 `Sessions.pushInto` 的那几份入参（入站那两条要看的） */
  const pushed: Record<string, unknown>[] = [];
  /** 这一趟走过的写口（方法名：删一段、改名字那几条要看的） */
  const mutates: string[] = [];
  /** 递给 `Sessions.rename` 的那两份入参 */
  const renames: Record<string, unknown>[] = [];
  /** 递给 `Sessions.createIn` / `Sessions.resume` 的那几份入参（`systemPrompt` 那一格看的就是它们） */
  const created: Record<string, unknown>[] = [];
  const resumed: Record<string, unknown>[] = [];
  /** `Sessions.delete` 被叫上那一刻，这一段的流退了没有（先退订还是先删，看这一格） */
  let endedWhenDeleted: boolean | undefined;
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
        return [...(row === undefined ? [] : [row]), ...children.values()];
      },
      async viewOf(sessionId: string): Promise<unknown> {
        const child = children.get(sessionId);
        if (child === undefined) {
          throw new HostFailure(
            "not-found",
            "session-missing",
            `认不出会话「${sessionId}」：库上没有这一行`,
            { entity: "session", sessionId },
          );
        }
        return child;
      },
      watchRows(
        listener: (change: { sessionId: string; row: Record<string, unknown> | null }) => void,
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
      async createIn(workspaceId: string, input: Record<string, unknown>) {
        created.push({ workspaceId, ...input });
        return rowOf({ id: "s-new", sessionId: "s-new", workspaceId });
      },
      async wake(sessionId: string) {
        mutates.push("wake");
        return { id: sessionId };
      },
      async resume(sessionId: string, systemPrompt?: string) {
        mutates.push("resume");
        resumed.push({ sessionId, ...(systemPrompt === undefined ? {} : { systemPrompt }) });
        return { id: sessionId };
      },
      async pushInto(sessionId: string, input: Record<string, unknown>) {
        mutates.push("push");
        pushed.push({ sessionId, ...input });
        // 回执两格与 `Sessions.pushInto` 同形
        return { sessionId, messageId: "m1" };
      },
      async close(sessionId: string) {
        mutates.push("close");
        return undefined;
      },
      async delete(sessionId: string) {
        mutates.push("delete");
        endedWhenDeleted = ended;
        return { messages: 2, assets: 1, inbox: 0, sessions: 1 };
      },
      rename(sessionId: string, name: string) {
        mutates.push("rename");
        renames.push({ sessionId, name });
        // 宿主那一条的两道拒（`Sessions.rename`）：空名字与不存在的会话
        if (sessionId !== "s1") {
          throw new HostFailure("not-found", "session-missing", `会话「${sessionId}」不在`, {
            entity: "session",
            sessionId,
          });
        }
        const trimmed = name.trim();
        if (trimmed === "") {
          throw new HostFailure(
            "invalid-params",
            "input-invalid",
            `会话「${sessionId}」改不了名字：给的名字是空的`,
            { entity: "session", sessionId },
          );
        }
        return rowOf({ name: trimmed, nameSource: "user", updatedAt: 2 });
      },
      async cancel(sessionId: string) {
        mutates.push("cancel");
        return undefined;
      },
      async setModel(sessionId: string, input: Record<string, unknown>) {
        mutates.push("setModel");
        setModels.push({ sessionId, ...input });
        // 宿主那一条改的是这一行（`Sessions.setModel`）：模型那一格换了之后思考档回到跟随定义
        //（`thinkingLevel` 不给就是 `null`）
        row = {
          ...(row ?? rowOf({ id: sessionId, sessionId })),
          ...(input["modelId"] === undefined ? {} : { modelId: input["modelId"] }),
          thinkingLevel:
            input["thinkingLevel"] === undefined
              ? input["modelId"] === undefined
                ? (row?.thinkingLevel ?? null)
                : null
              : input["thinkingLevel"],
        };
        return row;
      },
      async watch(
        sessionId: string,
        onFrame: (frame: unknown) => void,
        onEnd: (end: HostStreamEnd) => void,
      ): Promise<HostStream> {
        pushFrame = onFrame;
        endStream = onEnd;
        // 新挂上来的一条是活着的：上一条被 `stop()` 收过场（`detach` 那一步），重挂就是另一条
        ended = false;
        // 宿主在订阅挂上那一刻先推一片当前状态快照（`sessionUpdates` 循环之前那一句）：
        // `session/resume` 的答复要等这一片发出去之后才走（`agent.ts` 的 `sendStateBeforeReply`）
        queueMicrotask(() =>
          onFrame({ sessionId, update: { sessionUpdate: "state_update", state: "idle" } }),
        );
        return stream;
      },
    },
    workspaces: {
      list: (): unknown[] => [{ id: "w1", cwd: "/tmp/project", name: "project", createdAt: 1 }],
      ensure: (cwd: string) => ({ id: "w1", cwd, name: "project", createdAt: 1 }),
    },
    assets: {
      upload: (input: { base64: string; mime: string; sessionId?: string }) => uploadAsset(input),
      bytesOf: async (assetId: string): Promise<unknown> => {
        asked.push(assetId);
        return await readAsset(assetId);
      },
    },
    forms: { answer: () => undefined },
    textModels: (): readonly unknown[] => data.models ?? FAKE_MODELS,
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
    /** 假的那一条更新流：`ended` 看得出这一层有没有退订 */
    stream,
    /** 一段子会话出现了（行刚来，`lineage` 指着 s1） */
    child(view: Record<string, unknown>): void {
      children.set(String(view["id"]), view);
      rowListener?.({ sessionId: String(view["id"]), row: view });
    },
    /** 一段已经出现的子会话改了（状态、名字……）：改完叫一声 */
    childChanged(id: string, changes: Record<string, unknown>): void {
      const before = children.get(id);
      if (before === undefined) throw new Error(`这一架里没有这一段子会话：${id}`);
      const next = { ...before, ...changes };
      children.set(id, next);
      rowListener?.({ sessionId: id, row: next });
    },
    /** 一段子会话删了（行没了）：从名下拿掉、叫一声 `row: null` */
    childRemoved(id: string): void {
      children.delete(id);
      rowListener?.({ sessionId: id, row: null });
    },
    push: (frame: unknown) => pushFrame?.(frame),
    end: (end: HostStreamEnd) => {
      ended = true;
      endStream?.(end);
    },
  };
}

/**
 * 起一条 ACP 连接：`initialize` 打完、`session/resume` 接上 s1。
 *
 * `options.replayFrom` 那一格进 `session/resume` 的入参（不给就是不带那一格）；`options.awaitResume`
 * 为 `false` 时不等到那一份答复 —— 重放那一条要在这中间推实时片，而答复要等重放跑完才来。
 */
async function connect(
  readAsset: (assetId: string) => Promise<unknown>,
  uploadAsset?: (input: { base64: string; mime: string }) => Promise<unknown>,
  options: {
    replayFrom?: unknown;
    history?: () => Promise<unknown>;
    awaitResume?: boolean;
    /** 假宿主里那一段会话的一行（不给就没这一段）：`configOptions` 要的那两格在它身上 */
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

/** 一条带图的整消息那一帧 */
function imageFrame(assetId: string): unknown {
  return {
    sessionId: "s1",
    update: {
      sessionUpdate: "agent_message",
      message: { id: "m1", content: [{ type: "image", assetId }] },
    },
  };
}

/** 一条正文片段那一帧（原样过线的那种） */
function chunkFrame(text: string): unknown {
  return {
    sessionId: "s1",
    update: { sessionUpdate: "agent_message_chunk", messageId: "m1", text },
  };
}

/** 线上第几帧是「带图的那一片」：正文里第一个块是 `image` */
function imageAt(seen: readonly AnyMessage[]): number {
  return seen.findIndex(
    (message) =>
      methodOf(message) === "session/update" &&
      contentOf(message)?.[0] !== undefined &&
      (contentOf(message)?.[0] as { type?: unknown }).type === "image",
  );
}

/** 线上第几帧是那条 `agent_message`（正文整份 upsert 那一片） */
function messageAt(seen: readonly AnyMessage[]): number {
  return seen.findIndex(
    (message) =>
      methodOf(message) === "session/update" &&
      updateOf(message)?.["sessionUpdate"] === "agent_message",
  );
}

/** 线上那几片 `tool_call_update`（顺序就是线上到的顺序） */
function toolUpdatesOf(seen: readonly AnyMessage[]): Record<string, unknown>[] {
  return seen
    .map(updateOf)
    .filter((update): update is Record<string, unknown> =>
      update === undefined ? false : update["sessionUpdate"] === "tool_call_update",
    );
}

/** 一条 assistant 的整消息：它请求了这几个调用 */
function requestedFrame(toolCalls: readonly unknown[]): unknown {
  return {
    sessionId: "s1",
    update: {
      sessionUpdate: "agent_message",
      message: { id: "m1", role: "assistant", tool_calls: toolCalls },
    },
  };
}

/** 一条 `role: "tool"` 的整消息（`overrides` 换掉状态、正文那几格） */
function toolFrame(overrides: Record<string, unknown> = {}): unknown {
  return {
    sessionId: "s1",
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

/** 线上第几帧是那一条正文片段 */
function chunkAt(seen: readonly AnyMessage[], text: string): number {
  return seen.findIndex(
    (message) => methodOf(message) === "session/update" && updateOf(message)?.["text"] === text,
  );
}

/**
 * 日志去处那一份替身：整份文件装着（`afterAll` 才还原），`recorded` 是这一条用例记下的那些行。
 *
 * 为什么整份都装：这几条接线用例收摊时会把连接关掉，队列里还没写完的那几帧与挂着的那个请求各落一句
 * 日志，那是用例自己收摊的噪声，不该写到真的 stderr 上。`serve()` 现在等这一层自己起的那几笔账
 * 落定才解开（`agent.ts` 的 `pending`），所以 `await served` 之后不会再冒出新行；记录那一格在收尾
 * 一开始就关上，是让收尾那几句也不混进 `recorded`（它们不归哪一条用例断言）。
 */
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
  // 记录那一格在这一刻关上：收摊那几句落不进来，也不写到真的 stderr 上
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
    host.push(chunkFrame("后面那一句"));

    await until(
      () => imageAt(wire.seen) >= 0 && chunkAt(wire.seen, "后面那一句") >= 0,
      "两帧都发出去",
    );

    // 发出去的就是 ACP 的 ImageContent：字节、类型、素材 id
    expect(contentOf(wire.seen[imageAt(wire.seen)]!)).toEqual([
      {
        type: "image",
        data: "iVBORw0KGgo=",
        mimeType: "image/png",
        _meta: { assetId: "asset-7" },
      },
    ]);
    // 先后：图那一帧先，正文片段后（取字节慢也不许把次序颠倒过来）
    expect(imageAt(wire.seen)).toBeLessThan(chunkAt(wire.seen, "后面那一句"));
    // 一份字节只问一次
    expect(host.asked).toEqual(["asset-7"]);
  });

  it("素材已删（not-found）：那一帧照旧发出去，图退成占位，链上后面那帧也跟着到", async () => {
    const { wire, host } = await connect(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new HostFailure("not-found", "asset-missing", "读不出素材「asset-gone」", {});
    });

    host.push(imageFrame("asset-gone"));
    host.push(chunkFrame("后面那一句"));

    await until(() => chunkAt(wire.seen, "后面那一句") >= 0, "链上后面那一帧到了");

    const at = messageAt(wire.seen);
    expect(at).toBeGreaterThanOrEqual(0);
    const blocks = contentOf(wire.seen[at]!) as { type: string; text?: string }[];
    expect(blocks[0]?.type).toBe("text");
    expect(blocks[0]?.text).toContain("asset-gone");
    expect(blocks[0]?.text).toContain("取不到");
    // 图那一帧先出去，链上后面那一帧后到
    expect(at).toBeLessThan(chunkAt(wire.seen, "后面那一句"));
    // 素材已删是很常的一条路：不为它记一行
    expect(recorded.some((line) => line.includes("cannot read the bytes"))).toBe(false);
  });

  it("这一条查询没成（不是素材已删）：记一行，帧照旧发出去，链不断", async () => {
    const { wire, host } = await connect(async () => {
      throw new HostFailure("internal", "host-down", "宿主这一条查询没成", {});
    });

    host.push(imageFrame("asset-7"));
    host.push(chunkFrame("后面那一句"));

    await until(() => chunkAt(wire.seen, "后面那一句") >= 0, "链上后面那一帧到了");

    expect(recorded.some((line) => line.includes('cannot read the bytes of asset "asset-7"'))).toBe(
      true,
    );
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
    host.end({ kind: "completed" });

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

    // 整条消息又 upsert 了两次（`carriesWholeMessage` 那几格每次变都发整条）
    host.push(requestedFrame([{ id: "call-1", function: { name: "read_file" } }]));
    host.push(toolFrame({ status: "completed" }));
    // 尾那一帧是个重器：它到了，前面那两帧一定已经过完了那道账
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(toolUpdatesOf(wire.seen).map((one) => one["status"])).toEqual(["pending", "completed"]);
    // 那一条消息自己照旧两片都发了（拦的只有工具调用那一档）
    expect(
      wire.seen.filter((one) => updateOf(one)?.["sessionUpdate"] === "agent_message"),
    ).toHaveLength(4);
  });
});

/** 一条 `session/prompt` 的发与答：这一层把它折成 `session.push` 的那一份入参 */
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
    expect(host.pushed).toEqual([{ sessionId: "s1", content: "一句话" }]);
  });

  it("图先过 asset.upload（带上 sessionId），session.push 拿到的是一组内容段", async () => {
    const uploaded: { base64: string; mime: string; sessionId?: string }[] = [];
    const { wire, host } = await connect(
      async () => undefined,
      async (input) => {
        uploaded.push(input as { base64: string; mime: string; sessionId?: string });
        // `uploadAsset` 交回的是素材那一行（不是 `{ asset: … }` 那一份回执）
        return {
          id: "asset-1",
          sha256: "0".repeat(64),
          mime: input.mime,
          size: 4,
          createdAt: 1,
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
    // `sessionId` 带上：它决定这份字节落在哪一段会话那台端点上
    expect(uploaded).toEqual([{ base64: "iVBORw0KGgo=", mime: "image/png", sessionId: "s1" }]);
    expect(host.pushed).toEqual([
      {
        sessionId: "s1",
        content: [
          { type: "text", text: "看图" },
          { type: "image", assetId: "asset-1", mimeType: "image/png", width: 8, height: 6 },
        ],
      },
    ]);
  });

  it("图落不了域：这一条 prompt 按宿主的分类过线（-32602），一条都不投出去", async () => {
    const { wire, host } = await connect(
      async () => undefined,
      async () => {
        throw new HostFailure(
          "invalid-params",
          "asset-too-large",
          "一张最多 4194304 字节（4MB）",
          {},
        );
      },
    );

    const reply = await sendPrompt(wire, [
      { type: "text", text: "看图" },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ]);

    expect(reply).toMatchObject({
      error: { code: -32602, message: "一张最多 4194304 字节（4MB）" },
    });
    // 不退回成「只发文字」：那等于把用户贴的图默默扔了
    expect(host.pushed).toEqual([]);
  });
});

/** 线上那几片更新的名字，按先后 */
function updateNames(wire: Wire): string[] {
  return wire.seen
    .map(updateOf)
    .filter((one): one is Record<string, unknown> => one !== undefined)
    .map((one) => String(one["sessionUpdate"]));
}

/** 线上那几片里 `replay_complete` 的片数 */
function completeCount(wire: Wire): number {
  return wire.seen.filter((one) => updateOf(one)?.["sessionUpdate"] === "replay_complete").length;
}

/** 历史那一条：`session.history` 回的 `messages` */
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
    // 末尾那一片 `state_update` 是宿主的当前状态快照（重放期间被扣住，放行后排在 `replay_complete`
    // 之后、答复之前 —— 协议要的就是这个次序，见 `agent.ts` 的 `sendStateBeforeReply`）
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

    // `replay_complete` 排在最后一个重放片之后、答复之前；被扣住的当前状态那一份在它之后、答复之前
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
    // 只有那一份当前状态快照（订阅挂上时宿主的快照，答复之前必有一片），没有一条重放的片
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

    // 那一片是宿主在订阅挂上那一刻推的快照（`sessionUpdates`），`sendStateBeforeReply` 等它写出去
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
        throw new HostFailure("internal", "history-failed", "读不出这一段的历史", {});
      },
    });

    expect(resumed).toMatchObject({ error: { code: -32603 } });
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
        // 卡在这里：这一拍里推的实时片就是「重放期间来的」
        reading();
        await gate;
        return { messages: [{ id: "m1", role: "user", content: "问一句" }] };
      },
    });

    await started;
    host.push(chunkFrame("实时那一句"));
    open();
    await wire.until(
      (message) => ((message as { id?: unknown }).id === 2 ? message : undefined),
      "session/resume 的答复",
    );

    const completeAt = wire.seen.findIndex(
      (one) => updateOf(one)?.["sessionUpdate"] === "replay_complete",
    );
    expect(completeAt).toBeGreaterThanOrEqual(0);
    // 扣住的那一片放行后照旧到了，而且是在收尾那一片之后
    expect(chunkAt(wire.seen, "实时那一句")).toBeGreaterThan(completeAt);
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
    // 收尾那一档带着正文：对端那边是空的，正等着这一份
    expect(calls[1]?.["content"]).toEqual([
      { type: "content", content: { type: "text", text: "读出来的是这些" } },
    ]);
    // 消息那几片照旧在各自那一次调用之前，收尾那一片排在最后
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

    // 实时那一路先把这一次调用跑到收尾
    host.push(requestedFrame([{ id: "call-1", function: { name: "read_file" } }]));
    await until(() => toolUpdatesOf(wire.seen).length === 1, "pending 那一片到了");
    host.push(toolFrame({ status: "completed" }));
    await until(() => toolUpdatesOf(wire.seen).length === 2, "收尾那一片到了");

    // 带游标再 resume 一次：那几笔账先清，于是历史里那一次调用是从头走的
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

/** 一片 `_notice`（那一行是 `noticeRowSchema` 那七格） */
function noticeFrame(overrides: Record<string, unknown> = {}): unknown {
  return {
    sessionId: "s1",
    update: {
      sessionUpdate: "_notice",
      notice: {
        id: "n1",
        level: "success",
        code: "handoff-done",
        sessionId: "s1",
        message: "交接完了",
        durationMs: null,
        createdAt: 1,
        ...overrides,
      },
    },
  };
}

/** 一片 `_session`（那一行是 `sessionViewSchema`，这一笔只读 `name` 与 `updatedAt`） */
function sessionFrame(overrides: Record<string, unknown> = {}): unknown {
  return {
    sessionId: "s1",
    update: {
      sessionUpdate: "_session",
      session: {
        sessionId: "s1",
        name: "读配置那一段",
        updatedAt: 1_700_000_000_000,
        alive: true,
        ...overrides,
      },
    },
  };
}

/** 一条定稿的 assistant 回话那一帧（`agent_message`），带上它那次请求的用量 */
function usageMessageFrame(
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cached_tokens?: number } = {
    prompt_tokens: 1234,
    completion_tokens: 56,
    total_tokens: 1290,
  },
): unknown {
  return {
    sessionId: "s1",
    update: {
      sessionUpdate: "agent_message",
      message: { id: "m1", role: "assistant", content: "答一句", usage },
    },
  };
}

/** 一轮结束那一帧：宿主在批尾发的 `state_update`（`state: "idle"` 且带 `stopReason`） */
function turnEndedFrame(stopReason = "end_turn"): unknown {
  return { sessionId: "s1", update: { sessionUpdate: "state_update", state: "idle", stopReason } };
}

/** 这一架里带着上下文窗口的模型清单：`model-a` 声明了 200000 那一个数，`model-b` 一台都没声明 */
const MODELS_WITH_WINDOW: readonly Record<string, unknown>[] = [
  {
    id: "model-a",
    name: "Model A",
    reasoningLevels: ["low", "high"],
    contextWindow: 200000,
  },
  { id: "model-b", name: "Model B", reasoningLevels: [] },
];

/** 线上那几片里叫这个名字的 */
function updatesNamed(wire: Wire, name: string): Record<string, unknown>[] {
  return wire.seen
    .map(updateOf)
    .filter((one): one is Record<string, unknown> => one?.["sessionUpdate"] === name);
}

describe("usage_update：一轮结束时报一次上下文用量", () => {
  it("一轮结束收到一片：`used` 是那次请求的 `prompt_tokens`、`size` 是模型的 contextWindow、`cost` 不出现", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, {
      session: rowOf(),
      models: MODELS_WITH_WINDOW,
    });

    host.push(
      usageMessageFrame({
        prompt_tokens: 1234,
        completion_tokens: 56,
        total_tokens: 1290,
        // 缓存那一档带着：`used` 仍旧是 `prompt_tokens` 原样，不扣它
        cached_tokens: 1000,
      }),
    );
    host.push(turnEndedFrame());
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    const usage = updatesNamed(wire, "usage_update");
    expect(usage).toEqual([{ sessionUpdate: "usage_update", used: 1234, size: 200000 }]);
    // `cost` 那一格不出现（这一侧没有价目那个事实：不发是「不变」，不是零）
    expect(usage[0]).not.toHaveProperty("cost");
    // 那一片排在它说的这一轮收尾之后
    const idleAt = wire.seen.findIndex(
      (one) => updateOf(one)?.["sessionUpdate"] === "state_update" && updateOf(one)?.["state"] === "idle",
    );
    const usageAt = wire.seen.findIndex((one) => updateOf(one)?.["sessionUpdate"] === "usage_update");
    expect(usageAt).toBeGreaterThan(idleAt);
  });

  it("模型没有声明 contextWindow：`size` 不出现，`used` 照发", async () => {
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

/** 一段子会话的视图：`lineage` 指着 s1（它是 s1 开出来的），默认在跑 */
function childView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return rowOf({
    id: "s-child",
    sessionId: "s-child",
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

    // 父会话里那一次开了子会话的工具调用：它照旧是父会话自己的 `tool_call_update`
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
    // 父会话那一条工具调用没有被拿掉、也没有被冒充成子会话的活动
    expect(toolUpdatesOf(wire.seen).map((one) => one["toolCallId"])).toEqual(["call-1"]);
  });

  it("子会话收场（idle）再被删掉（state: null）：同 id 跟着两条", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.child(childView());
    host.push(chunkFrame("一"));
    await until(() => chunkAt(wire.seen, "一") >= 0, "出现那一条到了");

    host.childChanged("s-child", { state: "idle" });
    host.push(chunkFrame("二"));
    await until(() => chunkAt(wire.seen, "二") >= 0, "idle 那一条到了");

    host.childRemoved("s-child");
    host.push(chunkFrame("三"));
    await until(() => chunkAt(wire.seen, "三") >= 0, "删了那一条到了");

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

    host.child(childView({ id: "s-other", sessionId: "s-other", lineage: "s9" }));
    host.child(childView({ id: "s-root", sessionId: "s-root", lineage: null }));
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "subagent_update")).toEqual([]);
  });

  it("同一份子会话状态重叫一声：逐格相同不再报第二片", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.child(childView());
    host.push(chunkFrame("一"));
    await until(() => chunkAt(wire.seen, "一") >= 0, "出现那一条到了");

    // `updatedAt` 变了但报出去的那几格没变：它是一次改名以外的写口
    host.childChanged("s-child", { updatedAt: 99 });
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
      severity: "_success",
      title: "交接完了",
      _meta: { code: "handoff-done", noticeId: "n1" },
    });
    expect(updatesNamed(wire, "_notice")).toEqual([]);
  });

  it("同一份 `_session` 重发：`_session` 每片照发，`session_info_update` 只发一片", async () => {
    const { wire, host } = await connect(async () => undefined);

    host.push(sessionFrame());
    host.push(sessionFrame());
    // 尾那一帧是个量度：它到了，前面那两片一定已经过完了那道账
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "_session")).toHaveLength(2);
    expect(updatesNamed(wire, "session_info_update")).toHaveLength(1);
    expect(updatesNamed(wire, "session_info_update")[0]).toEqual({
      sessionUpdate: "session_info_update",
      title: "读配置那一段",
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
    host.end({ kind: "completed" });

    host.push(sessionFrame());
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "session_info_update")).toHaveLength(2);
  });
});

/** 发一条请求，交回它那一份答复（这几条要看的都是「方法通不通、失败落哪个码」） */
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
    // 退订在前（照 `session/close` 的先例）：宿主删行那一刻这一段的流已经退了
    expect(host.endedWhenDeleted).toBe(true);
    expect(host.stream.ended).toBe(true);
  });

  it("session/delete：这一段在本地那几笔账也一并收了", async () => {
    const { wire, host } = await connect(async () => undefined);
    host.push(sessionFrame());
    await until(() => updatesNamed(wire, "session_info_update").length === 1, "元数据到了");

    await request(wire, 5, "session/delete", { sessionId: "s1" });
    // 重挂回这一段（`detach` 之后链上那几片不再发，所以要看这一段的账得先挂回来）：
    // 同一行再来时那一片元数据照发 —— 账没清就会被去重吃掉
    await request(wire, 6, "session/resume", { sessionId: "s1", cwd: "/tmp/project" });
    host.push(sessionFrame());
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");

    expect(updatesNamed(wire, "session_info_update")).toHaveLength(2);
  });

  it("session/delete：链上还在途的那几片不再发（对端已经把这一段丢了）", async () => {
    // `asset.get` 拖住 40ms：那一帧已经排在链上、还没发出去 —— 正好是 delete 进来的时候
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

    // 那一格是宿主 `trim()` 过的那个值（协议：客户端该显示它，而不是自己发过的那一份）
    expect(reply).toMatchObject({ result: { title: "新的名字" } });
    // 这一层不自己动那一句：请求里的那一份原样交给宿主
    expect(host.renames).toEqual([{ sessionId: "s1", name: "  新的名字  " }]);
  });

  it("空标题：落 -32602，而且是宿主那一条判的（这一层不另判一遍）", async () => {
    const { wire, host } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/set_title", { sessionId: "s1", title: "   " });

    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(host.renames).toHaveLength(1);
  });

  it("不存在的会话：落 -32002，带上那一段的 id", async () => {
    const { wire } = await connect(async () => undefined);

    const reply = await request(wire, 5, "session/set_title", {
      sessionId: "s9",
      title: "新的名字",
    });

    expect(reply).toMatchObject({ error: { code: -32002, data: { sessionId: "s9" } } });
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
    // 只有 connect 那一次 `Sessions.resume`；认目录与建会话一个都没叫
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

  it("session/resume 带 mcpServers：同样 -32602，没走宿主", async () => {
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

/** `initialize` 答复里 `capabilities.session` 那一格（能力的广告看的就是它） */
function sessionCapabilities(initialized: AnyMessage): Record<string, unknown> {
  const result = (
    initialized as {
      result?: { capabilities?: { session?: Record<string, unknown> } };
    }
  ).result;
  return result?.capabilities?.session ?? {};
}

describe("session/new 与 session/resume 的 systemPrompt（D9）", () => {
  it("initialize 广告 systemPrompt = {}：{} 说的就是只收 append 那一档，没有 override", async () => {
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
        // 两个 text 块：折法照 `promptText` 那一段（相邻的 text 直接相连）
        content: [
          { type: "text", text: "Always answer " },
          { type: "text", text: "in one short sentence." },
        ],
      },
    });

    expect(reply).toMatchObject({ result: { sessionId: "s-new" } });
    expect(host.created).toEqual([
      { workspaceId: "w1", systemPrompt: "Always answer in one short sentence." },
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
    expect(host.resumed.at(-1)).toEqual({ sessionId: "s1", systemPrompt: "Answer briefly." });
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

/** 一份答复里那张配置表（`session/new` / `session/resume` / `session/set_config_option` 都带这一格） */
function configOptionsIn(message: unknown): Record<string, unknown>[] {
  const result = (message as { result?: { configOptions?: unknown } }).result;
  const table = result?.configOptions;
  if (!Array.isArray(table)) throw new Error("这一份答复里没有 configOptions 那一格");
  return table as Record<string, unknown>[];
}

/** 表里那一格下拉（按 `configId` 找） */
function configOptionOf(
  table: readonly Record<string, unknown>[],
  configId: string,
): Record<string, unknown> | undefined {
  return table.find((one) => one["configId"] === configId);
}

/** 一格下拉的候选 value */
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
      session: rowOf({ modelId: "model-a", thinkingLevel: "low" }),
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

    expect(host.setModels).toEqual([{ sessionId: "s1", modelId: "model-b" }]);
    const table = configOptionsIn(reply);
    expect(configOptionOf(table, "model")).toMatchObject({ currentValue: "model-b" });
    // 换到一台一档都没声明的模型：思考那一格只剩「跟随定义」，而它自己就是当前值
    expect(configValuesOf(configOptionOf(table, "thinking"))).toEqual(["default"]);
  });

  it("session/set_config_option 换思考档：交宿主 thinkingLevel，答复里那张表的当前值跟着变", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, { session: rowOf() });

    const reply = await request(wire, 5, "session/set_config_option", {
      sessionId: "s1",
      configId: "thinking",
      type: "id",
      value: "low",
    });

    expect(host.setModels).toEqual([{ sessionId: "s1", thinkingLevel: "low" }]);
    expect(configOptionOf(configOptionsIn(reply), "thinking")).toMatchObject({
      currentValue: "low",
    });
  });

  it("选回「跟随定义」：交给宿主的是 thinkingLevel: null（行上那一格清掉）", async () => {
    const { wire, host } = await connect(async () => undefined, undefined, {
      session: rowOf({ thinkingLevel: "low" }),
    });

    const reply = await request(wire, 5, "session/set_config_option", {
      sessionId: "s1",
      configId: "thinking",
      type: "id",
      value: "default",
    });

    expect(host.setModels).toEqual([{ sessionId: "s1", thinkingLevel: null }]);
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

    host.push(sessionFrame({ modelId: "model-b", thinkingLevel: null }));
    await until(() => updatesNamed(wire, "config_option_update").length === 1, "那一整张表到了");

    const table = updatesNamed(wire, "config_option_update")[0]!["configOptions"] as Record<
      string,
      unknown
    >[];
    expect(configOptionOf(table, "model")).toMatchObject({ currentValue: "model-b" });
    expect(configValuesOf(configOptionOf(table, "thinking"))).toEqual(["default"]);

    // 同一行再来一遍：那个下拉一个字都没变，不再补一片
    host.push(sessionFrame({ modelId: "model-b", thinkingLevel: null }));
    host.push(chunkFrame("尾"));
    await until(() => chunkAt(wire.seen, "尾") >= 0, "尾那一帧到了");
    expect(updatesNamed(wire, "config_option_update")).toHaveLength(1);
  });
});
