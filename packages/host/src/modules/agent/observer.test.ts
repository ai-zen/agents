/**
 * 三条验收。
 *
 * 其一：一条带两个 `__asset_id` 的消息经观察者落库之后，`session_assets` 里恰两行；同一条
 * 消息再报一次 `messageChanged` 之后仍然是两行。
 *
 * 两半各管一件事：
 * - 少了登记，那份 Asset 就没人认领 —— 用户删了那条消息之后它会被当成无主的东西删掉，而列表里
 *   它又还在；
 * - 不幂等，「同一条消息被报很多次」就会把引用行乘以次数（流式期间一条长回答会被写很多次），
 *   `countByAsset` 于是永远归不了零。
 *
 * 其二：关机时 `inboxCleared` 不删库，没关机时照删。两者是同一个内核事实（`kill` 清空队列），
 * 后果却相反 —— 关机不是杀死那一段，还没被处理的那几句话一条都没作废，下次打开还要接着等。
 *
 * 其三：重装期间也不删库（`ReloadWindow`）。同一个事实在那一刻说的是「旧 Agent 没了」，而那些 InboxEntry
 * 正等着被装回来的 Agent 原样取走（`prd/05-control.md` 的「换模型不是杀死」）；窗口一关，同一个
 * 事实照旧是作废 —— 杀死就是杀死。
 */

import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  Agent,
  AgentError,
  AgentNS,
  Message,
  Model,
  type ModelDeclaration,
} from "@ai-zen/agents-core";

/** 不连网的模型桩：这些用例只验观察者，一个请求都不发 */
class IdleModel extends Model {
  readonly id = "model-1";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  async *run(): AsyncIterable<never> {}

  protected formatBody(): unknown {
    return {};
  }

  protected async post(): Promise<AsyncIterable<unknown>> {
    return (async function* () {})();
  }

  protected async *formatStream(): AsyncIterable<never> {}

  protected formatError(error: unknown): AgentError {
    return error instanceof AgentError ? error : new AgentError("request-failed", String(error));
  }
}
import type { AgentRuntime, RuntimeFact } from "@ai-zen/agents-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createBus } from "../../infra/bus.js";
import { openDatabase } from "../../infra/db.js";
import type { HostEvent } from "../events.js";
import { createTranslator } from "../i18n/index.js";
import { AssetService } from "../asset/service.js";
import { assetTable, sessionAssetTable } from "../asset/table.js";
import { NoticeService } from "../notice/service.js";
import { noticeTable } from "../notice/table.js";
import { messageTable } from "../session/messages.js";
import { sessionTable } from "../session/table.js";
import { WorkspaceService } from "../workspace/service.js";
import { workspaceTable } from "../workspace/table.js";
import { inboxTable } from "./inbox.js";
import { CrashDump } from "./crash-dump.js";
import { CrashNotice } from "./crash-notice.js";
import { HostObserver } from "./observer.js";

const dataRoots: string[] = [];

afterEach(() => {
  for (const dataRoot of dataRoots.splice(0)) rmSync(dataRoot, { recursive: true, force: true });
});

function setup() {
  const dataRoot = mkdtempSync(join(tmpdir(), "observer-"));
  dataRoots.push(dataRoot);

  const db = openDatabase(":memory:");
  workspaceTable(db).put({ id: "ws-1", name: "项目一", cwd: "/tmp/ws-1", createdAt: 1 });
  sessionTable(db).put({
    id: "s-1",
    workspaceId: "ws-1",
    name: "1712345678000",
    nameSource: "default",
    pinned: false,
    agentId: "agent-1",
    modelId: "model-1",
    thinkingLevel: null,
    autoHandoff: false,
    lineage: null,
    handoffThreshold: null,
    guardThreshold: null,
    createdAt: 1,
    updatedAt: 1,
  });

  const t = createTranslator(() => "zh");
  const messages = messageTable(db);
  const inbox = inboxTable(db);
  const assetRows = assetTable(db);
  const sessionAssets = sessionAssetTable(db);
  const assets = new AssetService({ assets: assetRows, sessionAssets, dataRoot, t });
  const events = createBus<HostEvent>();
  /** 客户端那一侧收到的东西 */
  const seen: HostEvent[] = [];
  events.subscribe((event) => seen.push(event));
  /** 观察者交给 `onError` 的每一条：错误本身与它贴的那个标签 */
  const errors: Array<{ error: unknown; what: string }> = [];
  /** 这段会话此刻在不在重装窗口里：用例改它，观察者每次现读 */
  let reloading = false;

  /** 现场落在哪个文件里说给用户听：与装配根同一套接法（真库、真通知服务） */
  const notices = new NoticeService({
    notices: noticeTable(db),
    events,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
  const crashNotice = new CrashNotice({
    notices,
    t,
    sessionExists: (sessionId) => sessionId === "s-1",
    onError: (error, what) => errors.push({ error, what }),
  });

  const listeners: Array<(fact: RuntimeFact) => void> = [];
  const observer = new HostObserver({
    messages,
    inbox,
    assets,
    events,
    onError: (error, what) => errors.push({ error, what }),
    suppressesPersist: () => false,
    isReloading: () => reloading,
    touchSession: () => {},
    // 现场转储落到这一次用例自己的临时数据根里：只有 `failed` 才会写，别的用例碰不到它。
    // 写成功之后那一句走真通知服务：路径到了用户看得见的地方，这条链接才算完
    crashDump: new CrashDump({
      dir: join(dataRoot, "logs", "crash"),
      onError: (error, what) => errors.push({ error, what }),
      announce: (input, file) => crashNotice.announce(input.sessionId, file),
    }),
  });
  observer.attach({
    observe: (listener: (fact: RuntimeFact) => void) => {
      listeners.push(listener);
      return () => undefined;
    },
  } as unknown as AgentRuntime);

  // Asset 行得先在：`session_assets.assetId` 指着它（引用行不能凭空造一个 id）
  const first = assets.store(Buffer.from("第一张图"), "image/png", "一.png");
  const second = assets.store(Buffer.from("第二张图"), "image/png", "二.png");

  return {
    messages,
    inbox,
    observer,
    crashDir: join(dataRoot, "logs", "crash"),
    notices,
    sessionAssets,
    errors,
    seen,
    first,
    second,
    /** 把这段会话放进 / 拿出重装窗口（`ReloadWindow` 那两格的替身） */
    setReloading: (value: boolean) => {
      reloading = value;
    },
    emit: (fact: RuntimeFact) => {
      for (const listener of listeners) listener(fact);
    },
  };
}

/** 带两段 Asset 引用的一条用户消息：`__asset_id` 是段上的本地标记，会原样落库 */
function messageWithAssets(id: string, assetIds: readonly string[]): AgentNS.Message {
  return new Message({
    id,
    role: AgentNS.Role.User,
    status: AgentNS.MessageStatus.Completed,
    content: [
      { type: "text", text: "这两张" },
      ...assetIds.map(
        (assetId) => ({ type: "image_url", image_url: { url: "" }, __asset_id: assetId }) as never,
      ),
    ],
  });
}

const agent = new Agent({ model: new IdleModel() });

/** 一段会话预置两条还没被处理的话：它们只活在 core 的队列里就会随进程消失，所以要落库 */
function presetInbox(inbox: ReturnType<typeof inboxTable>): void {
  inbox.insert("s-1", {
    messageId: "m-pending-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    priority: "high",
    source: { kind: "user" },
    content: "第一句还在等",
  });
  inbox.insert("s-1", {
    messageId: "m-pending-2",
    createdAt: "2026-01-01T00:00:01.000Z",
    priority: "high",
    source: { kind: "user" },
    content: "第二句还在等",
  });
}

/** `kill` 清空队列时 core 报的那一条 */
function inboxClearedFact(): RuntimeFact {
  return {
    type: "inbox-cleared",
    sessionId: "s-1",
    agent,
    seq: 1,
    at: "2026-01-01T00:00:02.000Z",
    entries: [],
  };
}

describe("观察者登记Asset引用", () => {
  it("一条带两个 `__asset_id` 的消息落库之后恰两行引用，再报一次 `messageChanged` 仍是两行", () => {
    const { emit, first, second, sessionAssets, messages } = setup();
    const message = messageWithAssets("m-1", [first.id, second.id]);

    emit({
      type: "message-added",
      sessionId: "s-1",
      agent,
      seq: 1,
      at: "2026-01-01T00:00:00Z",
      message,
    });

    expect(sessionAssets.countByAsset(first.id)).toBe(1);
    expect(sessionAssets.countByAsset(second.id)).toBe(1);
    // 内容原样入库：`__asset_id` 还在那两段上（清理只发生在发出那一刻）
    expect(messages.get("m-1")?.content).toEqual(message.content);

    emit({
      type: "message-changed",
      sessionId: "s-1",
      agent,
      seq: 2,
      at: "2026-01-01T00:00:01Z",
      message,
    });

    expect(sessionAssets.countByAsset(first.id)).toBe(1);
    expect(sessionAssets.countByAsset(second.id)).toBe(1);
  });
});

describe("关机时排队区不作废", () => {
  it("没调 `shutdown()`：`inboxCleared` 照老样子把两行删掉", () => {
    const { emit, inbox } = setup();
    presetInbox(inbox);
    expect(inbox.listBySession("s-1")).toHaveLength(2);

    emit(inboxClearedFact());

    expect(inbox.listBySession("s-1")).toHaveLength(0);
  });

  it("调了 `shutdown()`：同一个事实不再删库，两行还在等下一次打开", () => {
    const { emit, inbox, observer } = setup();
    presetInbox(inbox);
    expect(inbox.listBySession("s-1")).toHaveLength(2);

    observer.shutdown();
    emit(inboxClearedFact());

    expect(inbox.listBySession("s-1").map((entry) => entry.messageId)).toEqual([
      "m-pending-1",
      "m-pending-2",
    ]);
  });
});

/**
 * 重装期间那一次清空。`kill()` 报的是同一个事实，但重装这条路上那些 InboxEntry 一条都没作废：装回来
 * 的时候它们会被原样放回队列（`restore` 刻意不报 `inboxAdded`），所以库行删了就再也回不来。
 * 窗口一关，同一个事实照旧是作废 —— 「杀死就作废」并没有因为这一格松掉。
 */
describe("重装期间排队区不作废", () => {
  it("窗口开着：`inboxCleared` 不删库、不推空队列；窗口一关，同一个事实照旧作废", () => {
    const { emit, inbox, setReloading, seen } = setup();
    presetInbox(inbox);

    setReloading(true);
    emit(inboxClearedFact());

    // 两行原样还在，顺序也没动
    expect(inbox.listBySession("s-1").map((entry) => entry.messageId)).toEqual([
      "m-pending-1",
      "m-pending-2",
    ]);
    // 客户端那一句也不发：它们排着的顺序没变，推一条空的就成了一句假话
    expect(seen).toEqual([]);

    setReloading(false);
    emit(inboxClearedFact());

    expect(inbox.listBySession("s-1")).toEqual([]);
    expect(seen).toEqual([{ type: "agent.inbox", sessionId: "s-1", inbox: [] }]);
  });
});

/** 投递那条路写下去的那一条（宿主自己投的 InboxEntry 都带 `messageId`） */
function pendingEntry(messageId: string, content: string) {
  return {
    messageId,
    createdAt: "2026-01-01T00:00:03.000Z",
    priority: "high" as const,
    source: { kind: "user" as const },
    content,
  };
}

/** 一段有正文的 InboxEntry 进队时 core 报的那一条 */
function inboxAddedFact(sessionId: string, entry: ReturnType<typeof pendingEntry>): RuntimeFact {
  return {
    type: "inbox-added",
    sessionId,
    agent,
    seq: 1,
    at: "2026-01-01T00:00:03.000Z",
    entry,
  };
}

describe("观察者写 inbox", () => {
  it("投递那条路已经先写过同一行：再来一条 `inboxAdded` 不报错，也不多一行", () => {
    const { emit, inbox, errors } = setup();
    const entry = pendingEntry("m-1", "这句话还在等");

    // 投递那一路的「先落库」：它排在 `push` 之前，所以观察者收到事实时这一行已经在库里
    inbox.insert("s-1", entry);
    emit(inboxAddedFact("s-1", entry));

    expect(errors).toEqual([]);
    expect(inbox.listBySession("s-1")).toHaveLength(1);
    expect(inbox.listBySession("s-1")[0]).toEqual(entry);
  });

  it("`sessionId` 指不到会话：这一次写库失败照旧被报成错误", () => {
    const { emit, errors } = setup();

    emit(inboxAddedFact("no-such-session", pendingEntry("m-1", "没处安放")));

    expect(errors).toHaveLength(1);
    expect(errors[0]?.what).toBe("inbox-write");
    expect(String(errors[0]?.error)).toMatch(/FOREIGN KEY|constraint/);
  });
});

describe("失败那一刻的现场转储", () => {
  it("`request-ready` 那一份与失败那条消息一起落盘，路径进日志、也进通知", async () => {
    const { emit, crashDir, errors, notices } = setup();

    const asked = new Message({
      id: "m-asked",
      role: AgentNS.Role.User,
      status: AgentNS.MessageStatus.Completed,
      content: "把这一步跑一遍",
    });
    const broken = new Message({
      id: "m-broken",
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Writing,
      content: "说到一半",
    });

    // 模型真正收到的那一份只在这一刻存在过
    emit({
      type: "request-ready",
      sessionId: "s-1",
      agent,
      seq: 1,
      at: "2026-01-01T00:00:01.000Z",
      request: { params: {}, tools: [], messages: [asked] },
    } as RuntimeFact);

    emit({
      type: "failed",
      sessionId: "s-1",
      agent,
      seq: 2,
      at: "2026-01-01T00:00:02.000Z",
      error: new AgentError("stream-failed", "流断了"),
      message: broken,
    } as RuntimeFact);

    // 异步写：等文件落地
    await vi.waitFor(() => {
      expect(readdirSync(crashDir).filter((name) => name.endsWith(".json"))).toHaveLength(1);
    });

    const [name] = readdirSync(crashDir);
    const dump = JSON.parse(readFileSync(join(crashDir, name!), "utf8")) as {
      request: { messages: AgentNS.Message[]; tools: string[] };
      failure: { error: { code: string; message: string }; messageId: string; message: unknown };
      live: { messages: unknown[] };
    };

    // 发出去的那一份逐字段相同：这就是「模型收到了什么」的唯一证据
    expect(dump.request.messages).toEqual([asked]);
    expect(dump.request.tools).toEqual([]);
    expect(dump.failure.error).toMatchObject({ code: "stream-failed", message: "流断了" });
    expect(dump.failure.messageId).toBe("m-broken");
    // 失败那条从没发出去过，只在现场这一块里
    expect(dump.failure.message).toMatchObject({ id: "m-broken", status: "writing" });
    // 错误照旧记一句，而转储本身没有出岔子（出了会是另一条 `crash-dump`）
    expect(errors.map((item) => item.what)).toEqual(["agent-failed"]);

    // 文件落地之后才说得上「它在哪」：这一句里是写下去的那个路径
    await vi.waitFor(() => {
      expect(notices.listBySession("s-1")).toHaveLength(1);
    });
    const [notice] = notices.listBySession("s-1");
    expect(notice?.sessionId).toBe("s-1");
    expect(notice?.message).toContain(join(crashDir, name!));
  });
});
