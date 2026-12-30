import { readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import {
  pathsUnder,
  seedCatalog,
  tempDir,
  testSeed,
  until,
  writeSettings,
} from "../../../test/bed.js";
import { App } from "../../app/App.js";
import type { AppDeps, Paths } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { ChatCompletionsModel } from "../models/ChatCompletionsModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { BuiltinToolsPlugin } from "../builtin-tools/index.js";
import {
  HANDOFF_CANCELLED_NOTICE_CODE,
  HANDOFF_DOCUMENT_NOTICE_CODE,
  HANDOFF_FAILED_NOTICE_CODE,
} from "./Document.js";
import { HandoffPlugin } from "./index.js";

function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

const PATH_LINE = /^- Handoff document absolute path: (.+)$/m;

const BODY = "# Handoff Document\n\n## 🎬 交接点\n\n自交接这一条路已经走完了。\n";

let writes = 0;

let hold: Promise<void> | undefined;

class HandoffModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "handoff-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    if (hold !== undefined) await hold;
    const instruction = request.messages.map((message) => plain(message.content)).join("\n");
    const path = PATH_LINE.exec(instruction)?.[1]?.trim();
    if (writes === 0 && path !== undefined) {
      writes += 1;
      yield {
        tool_calls: [
          {
            index: 0,
            id: "call-handoff",
            type: "function",
            function: { name: "write", arguments: JSON.stringify({ path, content: BODY }) },
          },
        ],
      };
      return;
    }
    yield { content: "The handoff document is written." };
  }

  protected formatBody(): unknown {
    throw new Error("HandoffModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("HandoffModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("HandoffModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const HANDOFF_FAMILY = "test-handoff-self";
MODEL_FAMILIES[HANDOFF_FAMILY] = HandoffModel;

const SUMMARY_FAMILY = "test-handoff-summary";

class SummaryModel extends ChatCompletionsModel {
  override async complete(_request: ChatRequest, signal?: AbortSignal): Promise<string> {
    await new Promise<void>((_done, fail) => {
      const abort = () => fail(new Error("aborted"));
      if (signal?.aborted === true) abort();
      else signal?.addEventListener("abort", abort, { once: true });
    });
    return "";
  }
}

MODEL_FAMILIES[SUMMARY_FAMILY] = SummaryModel;

const SUMMARY_WRITER_FAMILY = "test-handoff-summary-writer";

class SummaryWriterModel extends ChatCompletionsModel {
  override async complete(): Promise<string> {
    return BODY;
  }
  override async *run(): AsyncIterable<AgentNS.Delta> {
    yield { content: "ok" };
  }
}

MODEL_FAMILIES[SUMMARY_WRITER_FAMILY] = SummaryWriterModel;

const CATALOG = {
  version: 2,
  endpoints: [
    { id: "handoff-endpoint", base_url: "http://127.0.0.1:1/v1", api_key: "handoff-test" },
  ],
  text_models: [
    {
      id: "handoff-model",
      endpoint_id: "handoff-endpoint",
      model_name: "handoff-model",
      family: HANDOFF_FAMILY,
    },
    {
      id: "summary-model",
      endpoint_id: "handoff-endpoint",
      model_name: "summary-model",
      family: SUMMARY_FAMILY,
    },
    {
      id: "summary-writer-model",
      endpoint_id: "handoff-endpoint",
      model_name: "summary-writer-model",
      family: SUMMARY_WRITER_FAMILY,
    },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  writes = 0;
  hold = undefined;
  for (const one of opened.splice(0)) {
    await one.app.stop().catch(() => undefined);
    await rm(one.root, { recursive: true, force: true });
  }
});

async function testbed(model = "handoff-model"): Promise<{
  readonly app: App;
  readonly session_id: string;
  readonly cwd: string;
  readonly paths: Paths;
}> {
  const root = await tempDir("agents-handoff-document-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Handoff document testbed",
      messages: [{ role: "system", content: "You are the handoff document testbed assistant." }],
      custom: true,
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
      },
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ default_model: model }));

  const deps: AppDeps = {
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  };
  const app = new App(deps);
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  for (const plugin of [new BuiltinToolsPlugin(), new HandoffPlugin()]) app.use(plugin);
  await seedCatalog(paths, CATALOG);
  await app.start();

  const workspace = await app.workspaces.ensure(cwd);
  const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
  opened.push({ root, app });
  return { app, session_id: row.id, cwd, paths };
}

describe("自交接那一趟（mode: self）", () => {
  it("模型把文档写到指令给的那条路上：盘上有一份、历史换到存档会话、交接态放开", async () => {
    const { app, session_id, cwd } = await testbed();

    await app.sessions.wake(session_id);

    const handoff = app.handoff;
    await handoff.startDocument({
      session_id,
      mode: "self",
      minHandoffBytes: 1,
    });

    await until(() => app.sessions.isHandingOff(session_id), "这个会话进交接态");

    await until(
      async () =>
        (await app.notices.list(session_id)).some(
          (one) => one.code === HANDOFF_DOCUMENT_NOTICE_CODE,
        ),
      "这次交接的结局落到通知上",
      30_000,
    );

    const dir = join(cwd, ".ai-zen", "handoffs");
    const written = (await readdir(dir)).filter((name) => name.endsWith(".md"));
    expect(written).toHaveLength(1);
    expect(await readFile(join(dir, written[0] ?? ""), "utf-8")).toBe(BODY);

    const rows = await app.store.sessions.list();
    expect(rows).toHaveLength(2);
    const active = await app.sessions.row(session_id);
    const archived = rows.find((row) => row.id !== session_id);
    expect(archived?.name_source).toBe("handoff");
    expect(active?.handoff_from).toBe(archived?.id);
    expect(active?.archived_at ?? null).toBeNull();

    expect(app.sessions.isHandingOff(session_id)).toBe(false);
  }, 45_000);

  it("取消之后输出闸重新打开：会话照旧接话", async () => {
    const { app, session_id } = await testbed();

    await app.sessions.wake(session_id);

    let release!: () => void;
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    const handoff = app.handoff;
    await handoff.startDocument({
      session_id,
      mode: "self",
      minHandoffBytes: 1,
    });

    const pending = app.sessions.get(session_id);
    if (pending === undefined) throw new Error("这个会话不在运行：取不到那一根 live session");
    const session = await pending;

    await until(() => session.agent.isInboxOutputPaused, "交接轮次把输出闸关上");

    expect(handoff.cancelDocument(session_id)).toBe(true);

    await until(
      async () =>
        (await app.notices.list(session_id)).some(
          (one) => one.code === HANDOFF_CANCELLED_NOTICE_CODE,
        ),
      "取消的结局落到通知上",
    );
    await until(() => !app.sessions.isHandingOff(session_id), "交接态放开");
    expect(session.agent.isInboxOutputPaused).toBe(false);

    release();
  }, 45_000);

  it("外面把在跑的这一轮掐停（session.cancel）：不是取消交接，输出闸留在关闭、会话不自己接话", async () => {
    const { app, session_id } = await testbed();

    await app.sessions.wake(session_id);

    let release!: () => void;
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    const handoff = app.handoff;
    await handoff.startDocument({
      session_id,
      mode: "self",
      minHandoffBytes: 1,
    });

    const pending = app.sessions.get(session_id);
    if (pending === undefined) throw new Error("这个会话不在运行：取不到那一根 live session");
    const session = await pending;

    await until(() => session.agent.isInboxOutputPaused, "交接轮次把输出闸关上");

    await app.sessions.cancel(session_id);

    await until(
      async () =>
        (await app.notices.list(session_id)).some((one) => one.code === HANDOFF_FAILED_NOTICE_CODE),
      "被掐停的结局落到失败通知上",
    );
    await until(() => !app.sessions.isHandingOff(session_id), "交接态放开");

    const notices = await app.notices.list(session_id);
    expect(notices.some((one) => one.code === HANDOFF_CANCELLED_NOTICE_CODE)).toBe(false);
    expect(notices.find((one) => one.code === HANDOFF_FAILED_NOTICE_CODE)?.message).toContain(
      "this round was aborted",
    );
    expect(session.agent.isInboxOutputPaused).toBe(true);

    await session.push({ content: "接着说", priority: "high", source: { kind: "user" } });
    release();
    await new Promise((done) => setTimeout(done, 50));

    expect(
      (await app.notices.list(session_id)).some(
        (one) => one.code === HANDOFF_CANCELLED_NOTICE_CODE,
      ),
    ).toBe(false);
    expect(session.agent.isInboxOutputPaused).toBe(true);
    expect(session.agent.inboxSize).toBe(1);
    expect(session.agent.messages.some((one) => plain(one.content).includes("接着说"))).toBe(false);
  }, 45_000);

  it("独立交接（mode: summary）被取消：也算取消那一支，不发失败通知", async () => {
    const { app, session_id } = await testbed("summary-model");

    await app.sessions.wake(session_id);

    const handoff = app.handoff;
    await handoff.startDocument({
      session_id,
      mode: "summary",
      minHandoffBytes: 1,
    });

    await until(() => app.sessions.isHandingOff(session_id), "这个会话进交接态");
    expect(handoff.cancelDocument(session_id)).toBe(true);

    await until(
      async () =>
        (await app.notices.list(session_id)).some(
          (one) => one.code === HANDOFF_CANCELLED_NOTICE_CODE,
        ),
      "取消的结局落到通知上",
    );
    await until(() => !app.sessions.isHandingOff(session_id), "交接态放开");
    expect(
      (await app.notices.list(session_id)).some((one) => one.code === HANDOFF_FAILED_NOTICE_CODE),
    ).toBe(false);
  }, 45_000);

  it("交接前输出闸关着（自交接）：照常交接，换手后闸翻开、继续指令照常跑", async () => {
    const { app, session_id } = await testbed();

    await app.sessions.wake(session_id);
    const pending = app.sessions.get(session_id);
    if (pending === undefined) throw new Error("这个会话不在运行：取不到那一根 live session");
    const session = await pending;
    session.agent.pauseInboxOutput();

    await app.handoff.startDocument({ session_id, mode: "self", minHandoffBytes: 1 });

    await until(
      async () =>
        (await app.notices.list(session_id)).some(
          (one) => one.code === HANDOFF_DOCUMENT_NOTICE_CODE,
        ),
      "这次交接的结局落到通知上",
      30_000,
    );
    expect((await app.sessions.row(session_id))?.handoff_from ?? null).not.toBeNull();

    await until(
      () =>
        session.agent.state === "idle" &&
        session.agent.inboxSize === 0 &&
        session.agent.messages.some((message) =>
          plain(message.content).includes("The handoff is complete"),
        ),
      "换手后那一条继续指令跑完",
      10_000,
    );
    expect(session.agent.isInboxOutputPaused).toBe(false);
  }, 45_000);

  it("交接前输出闸关着（独立交接）：换手后闸翻开、继续指令照常跑", async () => {
    const { app, session_id } = await testbed("summary-writer-model");

    await app.sessions.wake(session_id);
    const pending = app.sessions.get(session_id);
    if (pending === undefined) throw new Error("这个会话不在运行：取不到那一根 live session");
    const session = await pending;
    session.agent.pauseInboxOutput();

    await app.handoff.startDocument({ session_id, mode: "summary", minHandoffBytes: 1 });

    await until(
      async () =>
        (await app.notices.list(session_id)).some(
          (one) => one.code === HANDOFF_DOCUMENT_NOTICE_CODE,
        ),
      "这次交接的结局落到通知上",
      30_000,
    );
    expect(session.agent.isInboxOutputPaused).toBe(false);

    await until(
      () =>
        session.agent.messages.some((message) =>
          plain(message.content).includes("The handoff is complete"),
        ),
      "换手后那一条继续指令被取走",
      10_000,
    );
  }, 45_000);
});
