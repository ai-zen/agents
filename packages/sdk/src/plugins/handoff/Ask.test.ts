import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { LifecycleContext } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pathsUnder, tempDir, testSeed, until, writeSettings } from "../../../test/bed.js";
import { App } from "../../app/App.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { BuiltinToolsPlugin } from "../builtin-tools/index.js";
import { GuardPlugin } from "../guard/index.js";
import { McpPlugin } from "../mcp/index.js";
import { PeerSessionsPlugin } from "../peer-sessions/index.js";
import { SkillsPlugin } from "../skills/index.js";
import { UserToolsPlugin } from "../user-tools/index.js";
import { hasDeclinedHandoff } from "./Ask.js";
import { autoHandoffHooks } from "./Auto.js";
import { HandoffPlugin } from "./index.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { DefinitionsPlugin } from "../definitions/index.js";
import { ConfigPlugin } from "../config/index.js";
import { SettingsPlugin } from "../settings/index.js";

const USED = 500_000;

const LINES = { handoff: 400_000, guard: 800_000 };

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

async function testbed(): Promise<{
  readonly app: App;
  readonly sessionId: string;
  readonly row: ReturnType<App["sessions"]["create"]>;
}> {
  const root = await tempDir("agents-handoff-ask-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Ask testbed assistant",
      messages: [{ role: "system", content: "You are the ask testbed assistant." }],
      custom: true,
      tokenThresholds: LINES,
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ defaultModel: "test-model" }));

  const app = new App({
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    paths,
    seed: testSeed(),
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  for (const plugin of [
    new BuiltinToolsPlugin(),
    new UserToolsPlugin(),
    new SkillsPlugin(),
    new McpPlugin(),
    new PeerSessionsPlugin(),
    new HandoffPlugin(),
    new GuardPlugin(),
  ]) {
    app.use(plugin);
  }
  await app.start();

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  opened.push({ root, app });
  return { app, sessionId: row.id, row };
}

function idleContext(sessionId: string): LifecycleContext {
  return {
    agent: {
      sessionId,
      messages: [{ role: "assistant", content: "done", usage: { prompt_tokens: USED } }],
    },
  } as unknown as LifecycleContext;
}

describe("撞软线连着来两次：一张表、一趟交接", () => {
  it("两次 `onIdle` 只挂出一张表、答完之后只起一趟交接", async () => {
    const { app, sessionId } = await testbed();
    const idle = autoHandoffHooks(app);

    await app.sessions.wake(sessionId);
    const begin = vi.spyOn(app.sessions, "beginHandoff");

    idle.onIdle(idleContext(sessionId));
    const first = await app.forms.list(sessionId);
    expect(first).toHaveLength(1);

    idle.onIdle(idleContext(sessionId));
    const second = await app.forms.list(sessionId);
    expect(second).toHaveLength(1);
    expect(second[0]?.id).toBe(first[0]?.id);

    const [form] = second;
    if (form === undefined) throw new Error("这个会话上没有挂着表");

    app.forms.answer(form.id, { action: "accept", content: { mode: "summary" } });
    await until(() => begin.mock.calls.length > 0, "第二趟进交接态");

    await new Promise((done) => setTimeout(done, 0));
    expect(begin).toHaveBeenCalledTimes(1);

    expect(await app.forms.list(sessionId)).toEqual([]);
  }, 30_000);

  it("一趟失败只报一条：两次 `onIdle` 交回的是同一趟", async () => {
    const { app, sessionId } = await testbed();
    const idle = autoHandoffHooks(app);

    idle.onIdle(idleContext(sessionId));
    idle.onIdle(idleContext(sessionId));
    const [form] = await app.forms.list(sessionId);
    if (form === undefined) throw new Error("这个会话上没有挂着表");

    app.forms.answer(form.id, { action: "accept", content: { mode: "self" } });
    await until(() => app.notices.list(sessionId).length > 0, "这次交接的失败落到通知上");

    await new Promise((done) => setTimeout(done, 0));

    expect(app.notices.list(sessionId).map((one) => one.code)).toEqual(["handoff-failed"]);
  }, 30_000);

  it("答「不交接」之后这一段不再问第二次，行上那一格一个字都不写", async () => {
    const { app, sessionId, row } = await testbed();
    const idle = autoHandoffHooks(app);

    idle.onIdle(idleContext(sessionId));
    const [form] = await app.forms.list(sessionId);
    if (form === undefined) throw new Error("这个会话上没有挂着表");

    app.forms.answer(form.id, { action: "accept", content: { mode: "no" } });
    await until(() => hasDeclinedHandoff(app, sessionId), "「不交接」记进这个会话的记忆格");

    idle.onIdle(idleContext(sessionId));
    expect(await app.forms.list(sessionId)).toEqual([]);

    expect(app.sessions.row(sessionId)).toEqual(row);
  }, 30_000);
});
