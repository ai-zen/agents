import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { LifecycleContext } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pathsUnder, tempDir, testSeed, until, writeSettings } from "../../../test/bed.js";
import { App } from "../../app/App.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { BuiltinToolsPlugin } from "../builtin-tools/index.js";
import { GuardPlugin } from "../guard/index.js";
import { McpPlugin } from "../mcp/index.js";
import { PeerSessionsPlugin } from "../peer-sessions/index.js";
import { SkillsPlugin } from "../skills/index.js";
import { UserToolsPlugin } from "../user-tools/index.js";
import { hasDeclinedHandoff } from "./Ask.js";
import { autoHandoffHooks } from "./Auto.js";
import { handoffCellsOf } from "./cells.js";
import { HandoffPlugin } from "./index.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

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
  readonly session_id: string;
  readonly row: Awaited<ReturnType<App["sessions"]["create"]>>;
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
      token_thresholds: LINES,
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ default_model: "test-model" }));

  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    paths,
    seed: testSeed(),
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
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

  const workspace = await app.workspaces.ensure(cwd);
  const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
  opened.push({ root, app });
  return { app, session_id: row.id, row };
}

function idleContext(session_id: string): LifecycleContext {
  return {
    agent: {
      session_id,
      messages: [{ role: "assistant", content: "done", usage: { prompt_tokens: USED } }],
    },
  } as unknown as LifecycleContext;
}

describe("撞软线连着来两次：一张表、一趟交接", () => {
  it("两次 `onIdle` 只挂出一张表、答完之后只起一趟交接", async () => {
    const { app, session_id } = await testbed();
    await app.handoff.updateAutoHandoff(session_id, "off");
    const idle = autoHandoffHooks(app);

    await app.sessions.wake(session_id);
    const begin = vi.spyOn(app.sessions, "beginHandoff");

    await idle.onIdle(idleContext(session_id));
    const first = await app.forms.list(session_id);
    expect(first).toHaveLength(1);

    await idle.onIdle(idleContext(session_id));
    const second = await app.forms.list(session_id);
    expect(second).toHaveLength(1);
    expect(second[0]?.id).toBe(first[0]?.id);

    const [form] = second;
    if (form === undefined) throw new Error("这个会话上没有挂着表");

    await app.forms.answer(form.id, { action: "accept", content: { mode: "summary" } });
    await until(() => begin.mock.calls.length > 0, "第二趟进交接态");

    await new Promise((done) => setTimeout(done, 0));
    expect(begin).toHaveBeenCalledTimes(1);

    expect(await app.forms.list(session_id)).toEqual([]);
  }, 30_000);

  it("一趟失败只报一条：两次 `onIdle` 交回的是同一趟", async () => {
    const { app, session_id } = await testbed();
    await app.handoff.updateAutoHandoff(session_id, "off");
    const idle = autoHandoffHooks(app);

    await idle.onIdle(idleContext(session_id));
    await idle.onIdle(idleContext(session_id));
    const [form] = await app.forms.list(session_id);
    if (form === undefined) throw new Error("这个会话上没有挂着表");

    await app.forms.answer(form.id, { action: "accept", content: { mode: "self" } });
    await until(
      async () => (await app.notices.list(session_id)).length > 0,
      "这次交接的失败落到通知上",
    );

    await new Promise((done) => setTimeout(done, 0));

    expect((await app.notices.list(session_id)).map((one) => one.code)).toEqual(["handoff-failed"]);
  }, 30_000);

  it("答「不交接」之后这一段不再问第二次，行上那一格一个字都不写", async () => {
    const { app, session_id } = await testbed();
    await app.handoff.updateAutoHandoff(session_id, "off");
    const row = await app.sessions.row(session_id);
    const idle = autoHandoffHooks(app);

    await idle.onIdle(idleContext(session_id));
    const [form] = await app.forms.list(session_id);
    if (form === undefined) throw new Error("这个会话上没有挂着表");

    await app.forms.answer(form.id, { action: "accept", content: { mode: "no" } });
    await until(() => hasDeclinedHandoff(app, session_id), "「不交接」记进这个会话的记忆格");

    await idle.onIdle(idleContext(session_id));
    expect(await app.forms.list(session_id)).toEqual([]);

    expect(await app.sessions.row(session_id)).toEqual(row);
  }, 30_000);
});

describe("自动交接开关三档", () => {
  it("缺省：主会话是关闭（询问），子会话是智能——无人值守直接发起自交接", async () => {
    const { app, session_id, row } = await testbed();
    expect(handoffCellsOf(row).auto_handoff).toBe("off");

    const child = await app.sessions.create({
      workspace_id: row.workspace_id,
      agent_id: "default",
      lineage: session_id,
    });
    expect(handoffCellsOf(child).auto_handoff).toBe("smart");

    const start = vi
      .spyOn(app.handoff, "startDocument")
      .mockResolvedValue({ session_id: child.id, mode: "self" });
    await autoHandoffHooks(app).onIdle(idleContext(child.id));
    expect(start).toHaveBeenCalledWith({ session_id: child.id, mode: "self" });
  });

  it("智能 + 有人值守：挂一张表单询问", async () => {
    const { app, session_id } = await testbed();
    await app.handoff.updateAutoHandoff(session_id, "smart");
    await app.sessions.setAttended(session_id, true, new AbortController().signal);
    const start = vi.spyOn(app.handoff, "startDocument");
    await autoHandoffHooks(app).onIdle(idleContext(session_id));
    expect(start).not.toHaveBeenCalled();
    expect(await app.forms.list(session_id)).toHaveLength(1);
  });

  it("开启：有人值守也直接发起自交接", async () => {
    const { app, session_id } = await testbed();
    await app.handoff.updateAutoHandoff(session_id, "on");
    await app.sessions.setAttended(session_id, true, new AbortController().signal);
    const start = vi
      .spyOn(app.handoff, "startDocument")
      .mockResolvedValue({ session_id, mode: "self" });
    await autoHandoffHooks(app).onIdle(idleContext(session_id));
    expect(start).toHaveBeenCalledWith({ session_id, mode: "self" });
    expect(await app.forms.list(session_id)).toEqual([]);
  });

  it("关闭：无人值守也挂一张表单询问", async () => {
    const { app, session_id } = await testbed();
    await app.handoff.updateAutoHandoff(session_id, "off");
    const start = vi.spyOn(app.handoff, "startDocument");
    await autoHandoffHooks(app).onIdle(idleContext(session_id));
    expect(start).not.toHaveBeenCalled();
    expect(await app.forms.list(session_id)).toHaveLength(1);
  });
});
