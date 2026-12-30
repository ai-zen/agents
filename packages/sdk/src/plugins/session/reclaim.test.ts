import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { SessionRow } from "./records.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";

const CONFIG = {
  version: 2,
  endpoints: [{ id: "fake", base_url: "http://127.0.0.1:1/v1", api_key: "reclaim-test" }],
  text_models: [
    { id: "fake", endpoint_id: "fake", model_name: "fake", family: "chat-completions" },
  ],
};

const IDLE_PAST_LIMIT_MS = 11 * 60_000;

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

async function bench(): Promise<{
  readonly app: App;
  readonly workspace_id: string;
  readonly root: string;
}> {
  const root = await tempDir("agents-reclaim-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Reclaim testbed",
      messages: [{ role: "system", content: "You are the reclaim testbed assistant." }],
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
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  await seedCatalog(paths, CONFIG);
  await app.start();
  opened.push({ app, root });

  const workspace = await app.workspaces.ensure(cwd);
  const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
  await app.sessions.wake(row.id);
  return { app, workspace_id: workspace.id, root: row.id };
}

async function childOf(app: App, workspace_id: string, parent: string): Promise<SessionRow> {
  const row = await app.sessions.create({ workspace_id, agent_id: "default", lineage: parent });
  await app.sessions.wake(row.id);
  return row;
}

async function age(app: App, session_id: string): Promise<void> {
  const live = app.sessions.get(session_id);
  if (live === undefined) throw new Error(`会话「${session_id}」不在运行中`);
  const session = await live;
  session.lastActiveAt -= IDLE_PAST_LIMIT_MS;
}

describe("子会话回收", () => {
  it("非主叶子会话空闲超过时限：agent 从内存停掉，行记录与历史留着；主会话再旧也不动", async () => {
    const { app, workspace_id, root } = await bench();
    const child = await childOf(app, workspace_id, root);

    await age(app, root);
    await age(app, child.id);
    await app.sessions.reclaimIdle();

    expect(app.sessions.get(child.id)).toBeUndefined();
    expect(await app.sessions.row(child.id)).toBeDefined();
    expect((await app.sessions.viewOf(child.id)).alive).toBe(false);
    expect(app.sessions.get(root)).toBeDefined();
  }, 30_000);

  it("有运行中子会话的不回收；子会话被回收之后它成了叶子，下一轮才回收", async () => {
    const { app, workspace_id, root } = await bench();
    const child = await childOf(app, workspace_id, root);
    const grandchild = await childOf(app, workspace_id, child.id);

    for (const id of [root, child.id, grandchild.id]) await age(app, id);

    await app.sessions.reclaimIdle();
    expect(app.sessions.get(grandchild.id)).toBeUndefined();
    expect(app.sessions.get(child.id)).toBeDefined();

    await app.sessions.reclaimIdle();
    expect(app.sessions.get(child.id)).toBeUndefined();
    expect(app.sessions.get(root)).toBeDefined();
  }, 30_000);

  it("最近有活动的、有人值守的、以及设置为 0 时都不回收", async () => {
    const { app, workspace_id, root } = await bench();
    const fresh = await childOf(app, workspace_id, root);
    const attended = await childOf(app, workspace_id, root);
    const frozen = await childOf(app, workspace_id, root);

    await age(app, attended.id);
    await age(app, frozen.id);
    await app.sessions.setAttended(attended.id, true, new AbortController().signal);

    await app.settings.write("child_reclaim_minutes", 0);
    await app.sessions.reclaimIdle();
    expect(app.sessions.get(frozen.id)).toBeDefined();

    await app.settings.write("child_reclaim_minutes", 10);
    await app.sessions.reclaimIdle();
    expect(app.sessions.get(fresh.id)).toBeDefined();
    expect(app.sessions.get(attended.id)).toBeDefined();
    expect(app.sessions.get(frozen.id)).toBeUndefined();
  }, 30_000);

  it("gc 立即回收：不看时限也不看设置项，空闲的叶子子会话逐层回收，主会话不动", async () => {
    const { app, workspace_id, root } = await bench();
    const child = await childOf(app, workspace_id, root);
    const grandchild = await childOf(app, workspace_id, child.id);
    await app.settings.write("child_reclaim_minutes", 0);

    expect(await app.sessions.gc()).toEqual([grandchild.id]);
    expect(app.sessions.get(grandchild.id)).toBeUndefined();
    expect(app.sessions.get(child.id)).toBeDefined();

    expect(await app.sessions.gc()).toEqual([child.id]);
    expect(app.sessions.get(child.id)).toBeUndefined();
    expect(app.sessions.get(root)).toBeDefined();
    expect(await app.sessions.gc()).toEqual([]);
  }, 30_000);

  it("gc 不碰有人值守的叶子子会话", async () => {
    const { app, workspace_id, root } = await bench();
    const child = await childOf(app, workspace_id, root);
    await app.sessions.setAttended(child.id, true, new AbortController().signal);

    expect(await app.sessions.gc()).toEqual([]);
    expect(app.sessions.get(child.id)).toBeDefined();
  }, 30_000);
});
