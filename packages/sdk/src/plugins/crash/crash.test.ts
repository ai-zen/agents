import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentError, Model } from "@ai-zen/agents-core";
import type { AgentNS, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { pathsFor } from "../../app/paths.js";
import type { EndpointModelOptions } from "../../modules/models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../modules/models/registry.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import {
  pathsUnder,
  tempDir,
  testSeed,
  until,
  seedCatalog,
  writeSettings,
} from "../../../test/bed.js";
import { CRASH_DUMP_NOTICE_CODE, CrashPlugin } from "./index.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { DefinitionsPlugin } from "../definitions/index.js";
import { ConfigPlugin } from "../config/index.js";
import { SettingsPlugin } from "../settings/index.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

const BROKEN_URL = "http://127.0.0.1:1/v1";

class BrokenModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "broken";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(): AsyncIterable<AgentNS.Delta> {
    throw new AgentError(
      "request-failed",
      `连不上「${BROKEN_URL}/chat/completions」：fetch failed`,
    );
  }

  protected formatBody(): unknown {
    throw new Error("BrokenModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("BrokenModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("BrokenModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const BROKEN_FAMILY = "test-broken";

MODEL_FAMILIES[BROKEN_FAMILY] = BrokenModel;

const BROKEN_CONFIG = {
  version: 2,
  endpoints: [{ id: "broken", baseUrl: BROKEN_URL, apiKey: "crash-test" }],
  models: [{ id: "broken", endpointId: "broken", modelName: "broken", family: BROKEN_FAMILY }],
};

async function testbed(): Promise<{
  readonly root: string;
  readonly app: App;
  readonly cwd: string;
  readonly dataRoot: string;
}> {
  const root = await tempDir("agents-crash-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Crash testbed",
      messages: [{ role: "system", content: "You are the crash testbed assistant." }],
      custom: true,
      permissions: { tools: { allow: ["*"] }, skills: { allow: [] }, mcps: { allow: [] } },
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ defaultModel: "broken" }));

  const app = new App({
    paths,

    seed: testSeed(),
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  seedCatalog(store, BROKEN_CONFIG);
  app.use(new CrashPlugin());

  await app.start();
  opened.push({ root, app });
  return { root, app, cwd, dataRoot: paths.dataRoot };
}

async function dumpFiles(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [] as string[])).sort();
}

async function untilAsync(
  check: () => Promise<boolean>,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`等了 ${timeoutMs}ms 还没有：${what}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe("崩溃现场", () => {
  it("同一段会话失败两次：同码通知只留一条，且它指的是新的那一份现场", async () => {
    const { app, cwd, dataRoot } = await testbed();

    const crashDir = join(pathsFor(dataRoot).logs, "crash");
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });

    app.sessions.patch(row.id, { name: "崩溃现场那个会话", nameSource: "user" });
    const live = await app.sessions.wake(row.id);

    const firstEnded = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "第一句：这一轮必然失败" });
    await firstEnded;
    await untilAsync(async () => (await dumpFiles(crashDir)).length === 1, "第一份现场落盘");
    const [firstDump] = await dumpFiles(crashDir);

    const captured = JSON.parse(await readFile(join(crashDir, firstDump!), "utf8")) as {
      sessionId: string;
      error?: { message?: string };
      messages: { role: string; status?: string }[];
    };
    expect(captured.sessionId).toBe(row.id);
    expect(
      captured.messages.some(
        (message) => message.role === "assistant" && message.status === "error",
      ),
    ).toBe(true);
    expect(captured.error?.message).toContain("连不上");

    await until(
      () =>
        app.notices.list(row.id).filter((notice) => notice.code === CRASH_DUMP_NOTICE_CODE)
          .length === 1,
      "第一次失败之后推出一条 crash_dump 通知",
    );

    const secondEnded = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "第二句：这一轮也失败" });
    await secondEnded;
    await untilAsync(async () => (await dumpFiles(crashDir)).length >= 2, "第二份现场落盘");
    const dumps = await dumpFiles(crashDir);
    const newest = dumps.at(-1)!;
    expect(newest).not.toBe(firstDump);
    await until(
      () =>
        app.notices.list(row.id).some((notice) => notice.message.includes(join(crashDir, newest))),
      "那条通知指着新的那一份现场",
    );

    const notices = app.notices
      .list(row.id)
      .filter((notice) => notice.code === CRASH_DUMP_NOTICE_CODE);

    expect(notices).toHaveLength(1);

    expect(notices[0]!.message).toContain(join(crashDir, newest));
    expect(notices[0]!.message).not.toContain(join(crashDir, firstDump!));

    expect(notices[0]!.durationMs).toBeNull();
  }, 30_000);
});
