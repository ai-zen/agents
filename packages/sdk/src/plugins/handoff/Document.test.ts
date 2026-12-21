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
import type { EndpointModelOptions } from "../../modules/models/EndpointModel.js";
import { ChatCompletionsModel } from "../../modules/models/ChatCompletionsModel.js";
import { MODEL_FAMILIES } from "../../modules/models/registry.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../definitions/index.js";
import { ConfigPlugin } from "../config/index.js";
import { SettingsPlugin } from "../settings/index.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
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

const CATALOG = {
  version: 2,
  endpoints: [{ id: "handoff-endpoint", baseUrl: "http://127.0.0.1:1/v1", apiKey: "handoff-test" }],
  models: [
    {
      id: "handoff-model",
      endpointId: "handoff-endpoint",
      modelName: "handoff-model",
      family: HANDOFF_FAMILY,
    },
    {
      id: "summary-model",
      endpointId: "handoff-endpoint",
      modelName: "summary-model",
      family: SUMMARY_FAMILY,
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
  readonly sessionId: string;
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

  await writeSettings(paths, JSON.stringify({ defaultModel: model }));

  const deps: AppDeps = {
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  };
  const app = new App(deps);
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  for (const plugin of [new BuiltinToolsPlugin(), new HandoffPlugin()]) app.use(plugin);
  seedCatalog(store, CATALOG);
  await app.start();

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  opened.push({ root, app });
  return { app, sessionId: row.id, cwd, paths };
}

describe("自交接那一趟（mode: self，只写文档）", () => {
  it("模型把文档写到指令给的那条路上：盘上有一份、历史一条都不多、交接态放开", async () => {
    const { app, sessionId, cwd } = await testbed();

    await app.sessions.wake(sessionId);
    const before = app.store.sessionMessages.listBySession(sessionId).length;

    const handoff = app.handoff;
    if (handoff === undefined) throw new Error("这根上没有 app.handoff：用例装的那一颗不见了");
    await handoff.startDocument({
      sessionId,
      mode: "self",
      kind: "document",
      minHandoffBytes: 1,
    });

    await until(() => app.sessions.isHandingOff(sessionId), "这个会话进交接态");

    await until(
      () => app.notices.list(sessionId).some((one) => one.code === HANDOFF_DOCUMENT_NOTICE_CODE),
      "这次交接的结局落到通知上",
      30_000,
    );

    const dir = join(cwd, ".ai-zen", "handoffs");
    const written = (await readdir(dir)).filter((name) => name.endsWith(".md"));
    expect(written).toHaveLength(1);
    expect(await readFile(join(dir, written[0] ?? ""), "utf-8")).toBe(BODY);

    expect(app.store.sessionMessages.listBySession(sessionId)).toHaveLength(before);

    expect(app.sessions.isHandingOff(sessionId)).toBe(false);
  }, 45_000);

  it("取消之后输出闸重新打开：会话照旧接话", async () => {
    const { app, sessionId } = await testbed();

    await app.sessions.wake(sessionId);

    let release!: () => void;
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    const handoff = app.handoff;
    if (handoff === undefined) throw new Error("这根上没有 app.handoff：用例装的那一颗不见了");
    await handoff.startDocument({
      sessionId,
      mode: "self",
      kind: "document",
      minHandoffBytes: 1,
    });

    const pending = app.sessions.get(sessionId);
    if (pending === undefined) throw new Error("这个会话不在运行：取不到那一根 live session");
    const session = await pending;

    await until(() => session.agent.isInboxOutputPaused, "交接轮次把输出闸关上");

    expect(handoff.cancelDocument(sessionId)).toBe(true);

    await until(
      () => app.notices.list(sessionId).some((one) => one.code === HANDOFF_CANCELLED_NOTICE_CODE),
      "取消的结局落到通知上",
    );
    await until(() => !app.sessions.isHandingOff(sessionId), "交接态放开");
    expect(session.agent.isInboxOutputPaused).toBe(false);

    release();
  }, 45_000);

  it("外面把在跑的这一轮掐停（session.cancel）：不是取消交接，输出闸留在关闭、会话不自己接话", async () => {
    const { app, sessionId } = await testbed();

    await app.sessions.wake(sessionId);

    let release!: () => void;
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    const handoff = app.handoff;
    if (handoff === undefined) throw new Error("这根上没有 app.handoff：用例装的那一颗不见了");
    await handoff.startDocument({
      sessionId,
      mode: "self",
      kind: "document",
      minHandoffBytes: 1,
    });

    const pending = app.sessions.get(sessionId);
    if (pending === undefined) throw new Error("这个会话不在运行：取不到那一根 live session");
    const session = await pending;

    await until(() => session.agent.isInboxOutputPaused, "交接轮次把输出闸关上");

    await app.sessions.cancel(sessionId);

    await until(
      () => app.notices.list(sessionId).some((one) => one.code === HANDOFF_FAILED_NOTICE_CODE),
      "被掐停的结局落到失败通知上",
    );
    await until(() => !app.sessions.isHandingOff(sessionId), "交接态放开");

    const notices = app.notices.list(sessionId);
    expect(notices.some((one) => one.code === HANDOFF_CANCELLED_NOTICE_CODE)).toBe(false);
    expect(notices.find((one) => one.code === HANDOFF_FAILED_NOTICE_CODE)?.message).toContain(
      "本轮被中止",
    );
    expect(session.agent.isInboxOutputPaused).toBe(true);

    session.push({ content: "接着说", priority: "high", source: { kind: "user" } });
    release();
    await new Promise((done) => setTimeout(done, 50));

    expect(
      app.notices.list(sessionId).some((one) => one.code === HANDOFF_CANCELLED_NOTICE_CODE),
    ).toBe(false);
    expect(session.agent.isInboxOutputPaused).toBe(true);
    expect(session.agent.inboxSize).toBe(1);
    expect(session.agent.messages.some((one) => plain(one.content).includes("接着说"))).toBe(false);
  }, 45_000);

  it("独立交接（mode: summary）被取消：也算取消那一支，不发失败通知", async () => {
    const { app, sessionId } = await testbed("summary-model");

    await app.sessions.wake(sessionId);

    const handoff = app.handoff;
    if (handoff === undefined) throw new Error("这根上没有 app.handoff：用例装的那一颗不见了");
    await handoff.startDocument({
      sessionId,
      mode: "summary",
      kind: "document",
      minHandoffBytes: 1,
    });

    await until(() => app.sessions.isHandingOff(sessionId), "这个会话进交接态");
    expect(handoff.cancelDocument(sessionId)).toBe(true);

    await until(
      () => app.notices.list(sessionId).some((one) => one.code === HANDOFF_CANCELLED_NOTICE_CODE),
      "取消的结局落到通知上",
    );
    await until(() => !app.sessions.isHandingOff(sessionId), "交接态放开");
    expect(app.notices.list(sessionId).some((one) => one.code === HANDOFF_FAILED_NOTICE_CODE)).toBe(
      false,
    );
  }, 45_000);
});
