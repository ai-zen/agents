import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { AgentHooks, InnerLoopContext, OuterLoopContext } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "../../app/App.js";
import type { Session } from "../../modules/session/Session.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, seedCatalog, writeSettings } from "../../../test/bed.js";
import { BuiltinToolsPlugin } from "../builtin-tools/index.js";
import { McpPlugin } from "../mcp/index.js";
import { SkillsPlugin } from "../skills/index.js";
import { UserToolsPlugin } from "../user-tools/index.js";
import { AutoRefreshPlugin } from "./index.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { DefinitionsPlugin } from "../definitions/index.js";
import { ConfigPlugin } from "../config/index.js";
import { SettingsPlugin } from "../settings/index.js";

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

async function testbed(cell?: unknown): Promise<Testbed> {
  const root = await tempDir("agents-auto-refresh-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);

  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "all-tools.json"),
    JSON.stringify({
      version: 2,
      id: "all-tools",
      name: "All Tools",
      permissions: { allow: { tools: ["*"], skills: [], mcps: [] } },
    }),
    "utf-8",
  );

  const document: Record<string, unknown> = {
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

  const settingsText = JSON.stringify({
    defaultModel: "m",
    ...(cell === undefined ? {} : { autoRefreshTools: cell }),
  });

  await writeSettings(paths, settingsText);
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
  seedCatalog(store, document);

  for (const plugin of [
    new BuiltinToolsPlugin(),
    new UserToolsPlugin(),
    new SkillsPlugin(),
    new McpPlugin(),
    new AutoRefreshPlugin(),
  ]) {
    app.use(plugin);
  }
  await app.start();
  opened.push({ root, app });

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "all-tools" });
  const session = await app.sessions.wake(row.id);
  return { app, cwd, workspaceId: workspace.id, session };
}

async function writeTool(cwd: string, name: string): Promise<void> {
  await mkdir(join(cwd, ".agents", "tools"), { recursive: true });
  await writeFile(
    join(cwd, ".agents", "tools", `${name}.mjs`),
    `export default {\n  name: ${JSON.stringify(name)},\n  description: "written after the session woke up",\n  parameters: { type: "object", properties: {} },\n  async call() {\n    return ${JSON.stringify(name)};\n  },\n};\n`,
    "utf-8",
  );
}

function toolNames(session: Session): string[] {
  return session.agent.tools.map((tool) => tool.name);
}

async function dispatchInner(hooks: AgentHooks, session: Session): Promise<void> {
  const ctx = {
    agent: session.agent,
    request: { params: {}, messages: [], tools: [] },
  } as unknown as InnerLoopContext;
  await hooks.onInnerLoopStart?.(ctx);
}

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

    await app.workspaces.reload(workspaceId);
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

    expect(toolNames(session)).toContain("late_broken");
    const said = written.filter((line) => line.includes("autoRefreshTools"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('"every-request"');
    expect(said[0]).toContain("inner-loop-start");

    await dispatchInner(hooks, session);
    expect(written.filter((line) => line.includes("autoRefreshTools"))).toHaveLength(1);
  }, 30_000);

  it("这一格归这一颗：那一档写成谁也不认的 → 写口拒（登记与那一判在设置那一域）", async () => {
    const { app } = await testbed("off");

    await expect(app.settings.write("autoRefreshTools", "every-request")).rejects.toThrow(
      /autoRefreshTools/,
    );

    await expect(
      app.settings.write("autoRefreshTools", "outer-loop-start"),
    ).resolves.toBeUndefined();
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

    await Promise.all([dispatchInner(hooks, session), dispatchInner(hooks, session)]);

    expect(refreshed).toBe(1);
    expect(toolNames(session).filter((name) => name === "late_once")).toHaveLength(1);
  }, 30_000);
});
