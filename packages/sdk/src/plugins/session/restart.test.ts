import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import {
  pathsUnder,
  seedCatalog,
  tempDir,
  testSeed,
  until,
  writeSettings,
} from "../../../test/bed.js";
import type { SessionUpdateFrame } from "./updates.js";

const REPLY = "假答复";

class FakeModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "fake";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    _request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    yield { content: REPLY };
  }

  protected formatBody(): unknown {
    throw new Error("FakeModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("FakeModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("FakeModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const FAMILY = "test-restart-stream";
MODEL_FAMILIES[FAMILY] = FakeModel;

const CONFIG = {
  version: 2,
  endpoints: [{ id: "fake", base_url: "http://127.0.0.1:1/v1", api_key: "restart-test" }],
  text_models: [{ id: "fake", endpoint_id: "fake", model_name: "fake", family: FAMILY }],
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

async function testbed(): Promise<{ readonly app: App; readonly cwd: string }> {
  const root = await tempDir("agents-restart-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Restart testbed",
      token_thresholds: { handoff: 400_000, guard: 800_000 },
      messages: [{ role: "system", content: "You are the restart testbed assistant." }],
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
      },
    }),
    "utf-8",
  );
  await writeSettings(paths, JSON.stringify({ default_model: "fake" }));

  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  await seedCatalog(paths, CONFIG);
  await app.start();
  opened.push({ root, app });
  return { app, cwd };
}

interface Feed {
  readonly frames: SessionUpdateFrame[];
  readonly ended: () => boolean;
}

async function subscribed(app: App, session_id: string): Promise<Feed> {
  const frames: SessionUpdateFrame[] = [];
  let ended = false;
  void (async () => {
    for await (const frame of app.sessions.updatesOf(session_id)) frames.push(frame);
    ended = true;
  })();
  await until(() => frames.length > 0, "订阅先收到快照帧");
  return { frames, ended: () => ended };
}

function sessionsAlive(frames: readonly SessionUpdateFrame[]): (boolean | null)[] {
  const out: (boolean | null)[] = [];
  for (const frame of frames) {
    if (frame.update.sessionUpdate !== "_session") continue;
    out.push(frame.update.session?.alive ?? null);
  }
  return out;
}

function answered(frames: readonly SessionUpdateFrame[], text: string): boolean {
  return frames.some((frame) => {
    if (frame.update.sessionUpdate !== "agent_message") return false;
    const content = frame.update.message.content;
    return typeof content === "string" && content.includes(text);
  });
}

describe("会话被 restart 换掉之后，更新流跟着新会话走", () => {
  it("restart 之后流不断：新会话的 _session 与后续回帧照样走同一条流", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.wake(row.id);

    const feed = await subscribed(app, row.id);
    await app.sessions.restart(row.id);

    await until(() => sessionsAlive(feed.frames).length > 0, "流里出现新会话的 _session 帧");
    expect(sessionsAlive(feed.frames)).toEqual([true]);
    expect(feed.ended()).toBe(false);

    const at = feed.frames.findIndex(
      (frame) => frame.update.sessionUpdate === "_session" && frame.update.session?.alive === true,
    );
    expect(feed.frames.slice(at + 1).map((frame) => frame.update.sessionUpdate)).toContain(
      "state_update",
    );

    await app.sessions.pushInto(row.id, { content: "换掉之后那句话" });
    await until(() => answered(feed.frames, REPLY), "重启之后的回帧到了订阅者这里");
    expect(feed.ended()).toBe(false);
  }, 30_000);

  it("改助手定义走完整链路：reloadDefinition 之后流照样活着", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.wake(row.id);

    const feed = await subscribed(app, row.id);
    await app.agents.update("default", {
      token_thresholds: { handoff: 400_000, guard: 900_000 },
    });

    await until(() => sessionsAlive(feed.frames).length > 0, "流里出现新会话的 _session 帧");

    await app.sessions.pushInto(row.id, { content: "改完定义之后那句话" });
    await until(() => answered(feed.frames, REPLY), "重新加载之后的回帧到了订阅者这里");
    expect(feed.ended()).toBe(false);
  }, 30_000);

  it("连着 restart 两次：一条流跟着换两次", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.wake(row.id);

    const feed = await subscribed(app, row.id);
    await app.sessions.restart(row.id);
    await until(() => sessionsAlive(feed.frames).length === 1, "第一次 restart 补一条 _session 帧");
    await app.sessions.restart(row.id);
    await until(
      () => sessionsAlive(feed.frames).length === 2,
      "第二次 restart 又补一条 _session 帧",
    );

    await app.sessions.pushInto(row.id, { content: "换两次之后那句话" });
    await until(() => answered(feed.frames, REPLY), "第二次重启之后的回帧到了订阅者这里");
    expect(feed.ended()).toBe(false);
  }, 30_000);

  it("wake 失败、没有后继：流照样收尾", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.wake(row.id);

    const feed = await subscribed(app, row.id);
    await app.sessions.patch(row.id, { model_id: "no-such-model" });
    await expect(app.sessions.restart(row.id)).rejects.toThrow();

    await until(() => feed.ended(), "没有后继的流收尾");
    expect(sessionsAlive(feed.frames).at(-1)).toBe(false);
  }, 30_000);

  it("close 之后流收尾，最后一帧是收尾帧", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.wake(row.id);

    const feed = await subscribed(app, row.id);
    await app.sessions.close(row.id);

    await until(() => feed.ended(), "关掉之后流收尾");
    expect(sessionsAlive(feed.frames).at(-1)).toBe(false);
  }, 30_000);

  it("delete 之后流收尾，最后一帧的 session 是 null", async () => {
    const { app, cwd } = await testbed();
    const workspace = await app.workspaces.ensure(cwd);
    const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    await app.sessions.wake(row.id);

    const feed = await subscribed(app, row.id);
    await app.sessions.delete(row.id);

    await until(() => feed.ended(), "删掉之后流收尾");
    expect(sessionsAlive(feed.frames).at(-1)).toBe(null);
  }, 30_000);
});
