import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { LifecycleContext } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pathsUnder, tempDir, testSeed, until } from "../../../test/bed.js";
import { App } from "../../app/App.js";
import { formHandlers } from "../../modules/form/procedures.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { builtinTools } from "../builtin-tools/index.js";
import { guard } from "../guard/index.js";
import { mcp } from "../mcp/index.js";
import { peerSessions } from "../peer-sessions/index.js";
import { skills } from "../skills/index.js";
import { userTools } from "../user-tools/index.js";
import { hasDeclinedHandoff } from "./Ask.js";
import { autoHandoffHooks } from "./Auto.js";
import { handoff } from "./index.js";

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
      tokenThresholds: LINES,
    }),
    "utf-8",
  );

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),

    settings: { read: async () => JSON.stringify({ defaultModel: "test-model" }), write: async () => {} },
    log: { warn: () => undefined, error: () => undefined },
    paths,
    seed: testSeed(),
  });
  for (const plugin of [
    builtinTools,
    userTools,
    skills,
    mcp,
    peerSessions,
    handoff,
    guard,
  ]) {
    app.install(plugin);
  }
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();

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
    const ctx = { app };
    const list = formHandlers(app)["form.list"];
    const idle = autoHandoffHooks(app);

    await app.sessions.wake(sessionId);
    const begin = vi.spyOn(app.sessions, "beginHandoff");

    idle.onIdle(idleContext(sessionId));
    const first = await list({ sessionId }, ctx);
    expect(first).toHaveLength(1);

    idle.onIdle(idleContext(sessionId));
    const second = await list({ sessionId }, ctx);
    expect(second).toHaveLength(1);
    expect(second[0]?.id).toBe(first[0]?.id);

    const [form] = second;
    if (form === undefined) throw new Error("这一段上没有挂着表");

    app.forms.answer(form.id, { action: "accept", content: { mode: "summary" } });
    await until(() => begin.mock.calls.length > 0, "第二趟进交接态");

    await new Promise((done) => setTimeout(done, 0));
    expect(begin).toHaveBeenCalledTimes(1);

    expect(await list({ sessionId }, ctx)).toEqual([]);
  }, 30_000);

  it("一趟失败只报一条：两次 `onIdle` 交回的是同一趟", async () => {
    const { app, sessionId } = await testbed();
    const ctx = { app };
    const list = formHandlers(app)["form.list"];
    const idle = autoHandoffHooks(app);

    idle.onIdle(idleContext(sessionId));
    idle.onIdle(idleContext(sessionId));
    const [form] = await list({ sessionId }, ctx);
    if (form === undefined) throw new Error("这一段上没有挂着表");

    app.forms.answer(form.id, { action: "accept", content: { mode: "self" } });
    await until(() => app.notices.list(sessionId).length > 0, "这一趟的失败落到通知上");

    await new Promise((done) => setTimeout(done, 0));

    expect(app.notices.list(sessionId).map((one) => one.code)).toEqual(["handoff_failed"]);
  }, 30_000);

  it("答「不交接」之后这一段不再问第二次，行上那一格一个字都不写", async () => {
    const { app, sessionId, row } = await testbed();
    const ctx = { app };
    const list = formHandlers(app)["form.list"];
    const idle = autoHandoffHooks(app);

    idle.onIdle(idleContext(sessionId));
    const [form] = await list({ sessionId }, ctx);
    if (form === undefined) throw new Error("这一段上没有挂着表");

    app.forms.answer(form.id, { action: "accept", content: { mode: "no" } });
    await until(() => hasDeclinedHandoff(app, sessionId), "「不交接」记进这一段的记忆格");

    idle.onIdle(idleContext(sessionId));
    expect(await list({ sessionId }, ctx)).toEqual([]);

    expect(app.sessions.row(sessionId)).toEqual(row);
  }, 30_000);
});
