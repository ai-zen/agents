/**
 * `autoRefresh` 那一条用例：**三档各挂在哪一档、写坏了按哪一档算、两个请求挨着来只刷一趟**
 * （`ACCEPTANCE.md` 5.19）。
 *
 * 判据为什么是这几条（`TRD.md` §13 的「人会做错、且错了没人发现」）：
 *
 * 1. **档位是产品对外说得出来的一件事**：用户写了 `off`（或者 `outer-loop-start`），而插件照旧每请求刷
 *    一遍，界面上那一格看起来是生效的、行为却与它无关 —— 这一条只能用「哪一种派发之后手上多了新工具」
 *    判，判据读的是 `session.agent.tools`（装配的可见结果），不是插件内部记了什么。
 * 2. **写坏的值不许静默兜底**：拼错一格按出厂档跑是对的（配置面有自己的校验），但不说一声就是
 *    「用户写的 `off` 从没生效过，而他不知道」—— 所以那一条同时判 stderr 有一句，且说清了写的是什么、
 *    按哪一档算。
 * 3. **两个请求挨着来**：同一段会话的两趟刷新同一个 `cwd` 交错读盘时，先 `forget` 再 `discover`
 *    那两步会插进彼此半路，而来源那几张表按目录记 —— 落下的那一份是谁的说不准，而那种错法不报错。
 *    判据是「两趟并发只发一条 `workspace.refreshed`」。
 *
 * 台面是真的 `App`（真装配、真 `Sessions`、真来源、真盘上的工具文件），只有模型是一台从不被调用的
 * 真模型实例（这一段只派发钩子，不发请求）。数据根在临时目录里，`afterEach` 里收会话、删目录。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { AgentHooks, InnerLoopContext, OuterLoopContext } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "../../app/App.js";
import type { Session } from "../../session/Session.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, seedCatalog } from "../../../test/bed.js";
import { reloadWorkspace } from "../../workspace/reload.js";
import { builtinTools } from "../builtin-tools/index.js";
import { mcp } from "../mcp/index.js";
import { skills } from "../skills/index.js";
import { userTools } from "../user-tools/index.js";
import { autoRefresh } from "./index.js";

/** 起过的那几台：`afterEach` 逐个收干净（先收会话再删目录，收尾那一步还要往数据根上写） */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

interface Testbed {
  readonly app: App;
  readonly cwd: string;
  readonly workspaceId: string;
  readonly session: Session;
}

/**
 * 一份台面：一份临时数据根、一条放行全部工具的定义、一段唤醒了的会话。
 *
 * `cell` 是盘上那一格 `autoRefreshTools`：`undefined` 就是「配置文件里没有这一格」（老配置的样子）。
 * 那一格走 `AppDeps.settings` 那个读写口（`settings.json`），于是 `App.start()` 读到的就是这一份；
 * `defaultModel` 也是设置（`config.json` 里那一格没人读了），所以它跟着这一份走。
 * 端点指着一个没人听的地址 —— 这一条用例一次请求都不发（只派发钩子，见 {@link dispatchInner}）。
 */
async function testbed(cell?: unknown): Promise<Testbed> {
  const root = await tempDir("agents-auto-refresh-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  // 一份放行全部工具的助手定义：不写它，建行落的是占位 id，装配按 `DENY_ALL` 走，一把工具都没有
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "all-tools.json"),
    JSON.stringify({
      version: 2,
      id: "all-tools",
      name: "All Tools",
      permissions: { allow: { tools: ["*"], skills: [], subagents: [], mcps: [] } },
    }),
    "utf-8",
  );

  const document: Record<string, unknown> = {
    // 数据根里那一份 config.json：这一代写下的每一份都带这一格（`app/generation.ts`）
    version: 2,
    endpoints: [
      { id: "ep", name: "EP", apiKey: "k", baseUrl: "http://127.0.0.1:1/v1", description: "" },
    ],
    models: [
      {
        id: "m",
        endpointId: "ep",
        modelName: "m",
        vision: false,
        tools: true,
        family: "chat-completions",
      },
    ],
    defaultModel: "m",
  };
  // 这一条用例只读设置那一份（写口是个空壳）：`defaultModel` 与那一档都在它里面
  const settingsText = JSON.stringify({
    defaultModel: "m",
    ...(cell === undefined ? {} : { autoRefreshTools: cell }),
  });

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => document, write: async () => {} },
    settings: { read: async () => settingsText, write: async () => {} },
    paths,
    // 出厂清单由用例自己交一份最小的（`testSeed`）：用例不依赖产品那份默认实现
    seed: testSeed(),
  });
  seedCatalog(app, document);
  // 装的是「发现得出来源的那几颗 + 被测的这一颗」：用户工具那两层目录必须有来源读，否则刷多少遍也
  // 看不见新文件。`mcp` 那一颗也装着（模块与它那条来源在同一颗里）：`reloadWorkspace` 的读数里有它那两格，
  // 没装它的根上每一趟都会写一句「没有 MCP 清单可重读」，而这一条用例判的不是那句话。
  for (const plugin of [builtinTools, userTools, skills, mcp, autoRefresh]) {
    app.install(plugin);
  }
  await app.start();
  opened.push({ root, app });

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "all-tools" });
  const session = await app.sessions.wake(row.id);
  return { app, cwd, workspaceId: workspace.id, session };
}

/** 往 `<cwd>/.agents/tools/` 里写一把新工具：用户那两层目录里近的那一层 */
async function writeTool(cwd: string, name: string): Promise<void> {
  await mkdir(join(cwd, ".agents", "tools"), { recursive: true });
  await writeFile(
    join(cwd, ".agents", "tools", `${name}.mjs`),
    `export default {\n  name: ${JSON.stringify(name)},\n  description: "written after the session woke up",\n  parameters: { type: "object", properties: {} },\n  async call() {\n    return ${JSON.stringify(name)};\n  },\n};\n`,
    "utf-8",
  );
}

/** 这一段手上现在有哪几把工具 */
function toolNames(session: Session): string[] {
  return session.agent.tools.map((tool) => tool.name);
}

/**
 * 派发一次「内循环开始」。
 *
 * 直接拿 `app.pipelines.hooks()` 折出来的那一份钩子派发，不跑一整轮请求：这一条用例判的是「哪一档
 * 派发之后手上多了新工具」，而一整轮要一台会说话的端点、一条真回复 —— 那些与这一档无关。
 * `request` 只有形状上的用处（这一颗的中间件一个字节都不读它）。
 */
async function dispatchInner(hooks: AgentHooks, session: Session): Promise<void> {
  const ctx = {
    agent: session.agent,
    request: { params: {}, messages: [], tools: [] },
  } as unknown as InnerLoopContext;
  await hooks.onInnerLoopStart?.(ctx);
}

/** 派发一次「外循环开始」（这一批从队列取到的那几条：这一段没在跑，空表就是它此刻的样子） */
async function dispatchOuter(hooks: AgentHooks, session: Session): Promise<void> {
  const ctx = { agent: session.agent, entries: [] } as unknown as OuterLoopContext;
  await hooks.onOuterLoopStart?.(ctx);
}

describe("自动刷新的时机", () => {
  it("出厂那一档（配置里没有这一格）：内循环开头刷一遍，外循环那一档不刷", async () => {
    const { app, cwd, session } = await testbed();
    const hooks = app.pipelines.hooks();
    await writeTool(cwd, "late_inner");
    expect(toolNames(session)).not.toContain("late_inner");

    // 先派发外循环：出厂这一档不归它管，手上还是那几把
    await dispatchOuter(hooks, session);
    expect(toolNames(session)).not.toContain("late_inner");

    await dispatchInner(hooks, session);
    expect(toolNames(session)).toContain("late_inner");
  }, 30_000);

  it("outer-loop-start：外循环开头才刷，内循环那一档不刷", async () => {
    const { app, cwd, session } = await testbed("outer-loop-start");
    const hooks = app.pipelines.hooks();
    await writeTool(cwd, "late_outer");
    expect(toolNames(session)).not.toContain("late_outer");

    await dispatchInner(hooks, session);
    expect(toolNames(session)).not.toContain("late_outer");

    await dispatchOuter(hooks, session);
    expect(toolNames(session)).toContain("late_outer");
  }, 30_000);

  it("off：两档派发都不刷，只有显式 workspace.reload 才生效", async () => {
    const { app, cwd, workspaceId, session } = await testbed("off");
    const hooks = app.pipelines.hooks();
    let refreshed = 0;
    app.on("workspace.refreshed", () => {
      refreshed += 1;
    });

    await writeTool(cwd, "late_off");
    await dispatchInner(hooks, session);
    await dispatchOuter(hooks, session);
    expect(toolNames(session)).not.toContain("late_off");
    expect(refreshed).toBe(0);

    // 人点了「重新加载」：那条过程照旧，与这一颗在不在无关
    await reloadWorkspace(app, workspaceId);
    expect(toolNames(session)).toContain("late_off");
  }, 30_000);

  it("写坏的值按出厂那一档算，并写一行 stderr 说清写的是什么、按哪一档算", async () => {
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });

    const { app, cwd, session } = await testbed("every-request");
    const hooks = app.pipelines.hooks();
    await writeTool(cwd, "late_broken");
    await dispatchInner(hooks, session);

    // 按出厂那一档算：内循环那一档真的刷了
    expect(toolNames(session)).toContain("late_broken");
    const said = written.filter((line) => line.includes("autoRefreshTools"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('"every-request"');
    expect(said[0]).toContain("inner-loop-start");

    // 同一个坏值再派发一次：不再重复那一句（一段长会话会把它刷满屏）
    await dispatchInner(hooks, session);
    expect(written.filter((line) => line.includes("autoRefreshTools"))).toHaveLength(1);
  }, 30_000);

  it("这一格归这一颗：那一档写成谁也不认的 → 写口拒（登记与那一判在设置那一域）", async () => {
    const { app } = await testbed("off");

    await expect(app.settings.write("autoRefreshTools", "every-request")).rejects.toThrow(
      /autoRefreshTools/,
    );
    // 写对的那一档照写（这一条的台面那个写口是空壳，判的只是「拒与不拒」）
    await expect(app.settings.write("autoRefreshTools", "outer-loop-start")).resolves.toBeUndefined();
  }, 30_000);

  it("同一段会话的两个请求挨着来：只刷一趟，第二趟等第一趟", async () => {
    const { app, cwd, session } = await testbed();
    const hooks = app.pipelines.hooks();
    let refreshed = 0;
    app.on("workspace.refreshed", (event) => {
      refreshed += 1;
      expect(event.name).toBe("workspace.refreshed");
    });
    await writeTool(cwd, "late_once");

    // 两趟派发在同一拍里起跑：第一趟已经在读盘，第二趟拿到的必须是同一句 promise
    await Promise.all([dispatchInner(hooks, session), dispatchInner(hooks, session)]);

    expect(refreshed).toBe(1);
    expect(toolNames(session).filter((name) => name === "late_once")).toHaveLength(1);
  }, 30_000);
});
