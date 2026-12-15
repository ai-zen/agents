/**
 * 撞软线连着来两次：这一段上只挂一张表、只起一趟交接（`ACCEPTANCE.md` 4.4，
 * `prd/07-handoff.md:48`「同一段会话上同时只挂一张这样的表……后来的人等的是同一张」）。
 *
 * 两次触发走的是**真的那一档钩子**（`Auto.ts` 的 `onIdle`），用量给在软线之上、硬线之下 —— 撞软线而
 * 没撞硬线，正是会问人那一格（`Auto.ts` 第 ③④⑤ 步）。判据读的是**线上那一格** `form.list` 与这段会话
 * 名下的通知。
 *
 * 台面是真的：真 `App`、真会话行、真过程实现。替身只有一份 `idle` 的现场（{@link idleContext}）：
 * 内核递进来的 `LifecycleContext` 在这一档上只被读两格（哪一段、上一次回答带上去多少输入），这一档
 * 连一个执行体都没造 —— 所以它手里那两格就是全部要用到的。
 *
 * 三条各盯一件事：
 *
 * 1. **只出一张表**：第二次 `onIdle` 之后 `form.list` 仍是那一条，id 不变（登记表那一侧的 `hanging`）；
 * 2. **只起一趟交接**：答「独立交接」之后这一段只进了一次交接态（`Sessions.beginHandoff` 只被叫一次）。
 *    这一段名下那份配置的端点没人听，所以那一趟写到一半会失败 —— 本用例判的不是它成不成，是它
 *    被起了几次：两趟各自起一次的话，第二趟会落在 `handoff-in-progress` 上（那正是「只挡前一半
 *    等于没挡」的那一种），而这里数到的就是 2；
 * 3. **一趟失败只报一条**：两次 `onIdle` 拿到的是同一趟，而那一趟起不来时用户只收到一条
 *    `handoff_failed` 通知 —— 报在那一趟身上，不报在触发它的那一次 `onIdle` 上（`Auto.ts` 的 `reportOnce`）。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { LifecycleContext } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pathsUnder, tempDir, testSeed, until } from "../../../test/bed.js";
import { App } from "../../app/App.js";
import { formHandlers } from "../../form/procedures.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { builtinTools } from "../builtin-tools/index.js";
import { guard } from "../guard/index.js";
import { mcp } from "../mcp/index.js";
import { peerSessions } from "../peer-sessions/index.js";
import { skills } from "../skills/index.js";
import { subAgents } from "../subagents/index.js";
import { userTools } from "../user-tools/index.js";
import { hasDeclinedHandoff } from "./Ask.js";
import { autoHandoffHooks } from "./Auto.js";
import { handoff } from "./index.js";

/** 上一次回答带上去的输入：软线（400 000）之上、硬线（800 000）之下 —— 撞软线、没撞硬线 */
const USED = 500_000;

/** 那两条线写在定义那一份上（`tokenThresholds`），读出来正是 `USED` 夹着的这一对 */
const LINES = { handoff: 400_000, guard: 800_000 };

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

/**
 * 一份台面 + 一段会话：临时数据根、真 `App`（内存库）、盘上那一条定义、一行没唤醒的会话。
 *
 * 不调 `App.start()`：那一趟会顺着出厂清单重新播一遍盘上的定义（`ensureDefaultAgent`），而这几条用例
 * 读的就是自己写下去的那两条线。
 */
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
    // 端点指着一个没人听的地址：这几条用例一次请求都不发（那一趟交接根本起不来）
    config: {
      read: async () => ({ ...testSeed().config, version: 2 }),
      write: async () => {},
    },
    // 偏好那几格住在 `settings.json`（`TRD.md` §18.3）：全局默认模型是设置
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
    subAgents,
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

/**
 * 一次 `idle` 的现场：哪一段会话、它上一次回答带上去多少输入。
 *
 * 这一档钩子只读这两格（`Auto.ts` 的 `sessionIdOf` 与 `lastPromptTokens`），读不到别的，所以这里也只给
 * 这两格 —— 给一个「像执行体」的替身反而会把「它其实读了什么」这件事藏起来。
 */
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
    // 这一条要看到「起了一趟交接」那一步（`Sessions.beginHandoff`），所以这一段得是活的：
    // 叫醒它（队列空着，一个请求都不发）
    await app.sessions.wake(sessionId);
    const begin = vi.spyOn(app.sessions, "beginHandoff");

    idle.onIdle(idleContext(sessionId));
    const first = await list({ sessionId }, ctx);
    expect(first).toHaveLength(1);

    // 用户还没答，第二次撞线就来了
    idle.onIdle(idleContext(sessionId));
    const second = await list({ sessionId }, ctx);
    expect(second).toHaveLength(1);
    expect(second[0]?.id).toBe(first[0]?.id);

    const [form] = second;
    if (form === undefined) throw new Error("这一段上没有挂着表");

    // 答「独立交接」：这一趟的判决就是「起一趟交接」
    app.forms.answer(form.id, { action: "accept", content: { mode: "summary" } });
    await until(() => begin.mock.calls.length > 0, "第二趟进交接态");
    // 两趟各自起一次的话，第二次 `beginHandoff` 就在随后几拍里：让它们都跑完再数
    await new Promise((done) => setTimeout(done, 0));
    expect(begin).toHaveBeenCalledTimes(1);
    // 答过的那一张离开登记表：这一段上不再有挂着的表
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

    // 答「自交接」：这一段没叫醒，所以那一趟在「能不能交」那一判上就起不来（`assertStartable`）
    app.forms.answer(form.id, { action: "accept", content: { mode: "self" } });
    await until(() => app.notices.list(sessionId).length > 0, "这一趟的失败落到通知上");
    // 两次 `onIdle` 各自挂过一个 `.catch` 的话，第二条通知就在随后几拍里：让它们都跑完再数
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

    // 再撞一次线：这一段答过「不交接」，不再问第二次（`ACCEPTANCE.md` 4.5）
    idle.onIdle(idleContext(sessionId));
    expect(await list({ sessionId }, ctx)).toEqual([]);

    // 行上那一格没有被写过：`autoHandoff` 本来就是关着的（走到这一问的前提就是它关着），
    // 记下这一次表态只落在内存那一格 —— 整行一点都不动
    expect(app.sessions.row(sessionId)).toEqual(row);
  }, 30_000);
});
