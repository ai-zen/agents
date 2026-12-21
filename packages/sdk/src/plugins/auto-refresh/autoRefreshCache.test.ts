import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../../modules/models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../modules/models/registry.js";
import { TOOLS_CHANGED_SOURCE_LABEL, toolsRecordOf } from "../../modules/session/tools.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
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

const REPLY = "假答复";

interface SeenMessage {
  readonly role: string;
  readonly hidden?: boolean;
  readonly source?: AgentNS.MessageSource;
  readonly content: string;
}

interface SeenRequest {
  readonly tools: string;
  readonly messages: readonly SeenMessage[];
}

const seen: SeenRequest[] = [];

function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

function payloadOf(content: string | undefined): unknown {
  const text = content ?? "";
  return JSON.parse(text.slice(text.indexOf("{")));
}

class CacheModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "auto-refresh-cache-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    seen.push({
      tools: JSON.stringify(request.tools),
      messages: request.messages.map((message) => ({
        role: message.role,
        hidden: message.hidden,
        source: message.source,
        content: plain(message.content),
      })),
    });
    yield { content: REPLY };
  }

  protected formatBody(): unknown {
    throw new Error("CacheModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("CacheModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("CacheModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const CACHE_FAMILY = "test-auto-refresh-cache";
MODEL_FAMILIES[CACHE_FAMILY] = CacheModel;

const CACHE_CONFIG = {
  version: 2,
  endpoints: [
    {
      id: "cache-endpoint",
      name: "Cache endpoint",
      apiKey: "k",
      baseUrl: "http://127.0.0.1:1/v1",
      description: "nobody listens here",
    },
  ],
  models: [
    {
      id: "cache-model",
      endpointId: "cache-endpoint",
      modelName: "cache-model",
      family: CACHE_FAMILY,
    },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  seen.length = 0;
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

type Live = Awaited<ReturnType<App["sessions"]["wake"]>>;

interface Bench {
  readonly app: App;
  readonly cwd: string;
  readonly id: string;
  readonly live: Live;
}

async function testbed(cell?: unknown): Promise<Bench> {
  const root = await tempDir("agents-auto-refresh-cache-");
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
      messages: [{ role: "system", content: "You are the auto-refresh cache testbed assistant." }],
      permissions: { allow: { tools: ["*"], skills: [], mcps: [] } },
    }),
    "utf-8",
  );

  const settingsText = JSON.stringify({
    defaultModel: "cache-model",
    ...(cell === undefined ? {} : { autoRefreshTools: cell }),
  });

  await writeSettings(paths, settingsText);
  const app = new App({
    paths,

    seed: testSeed(),

    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  seedCatalog(store, CACHE_CONFIG);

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

  app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
  const live = await app.sessions.wake(row.id);
  return { app, cwd, id: row.id, live };
}

async function writeTool(cwd: string, name: string): Promise<void> {
  await mkdir(join(cwd, ".agents", "tools"), { recursive: true });
  await writeFile(
    join(cwd, ".agents", "tools", `${name}.mjs`),
    `export default {\n  name: ${JSON.stringify(name)},\n  description: "written after the first request",\n  parameters: { type: "object", properties: {} },\n  async call() {\n    return ${JSON.stringify(name)};\n  },\n};\n`,
    "utf-8",
  );
}

function newToolRecord(name: string): unknown {
  return {
    name,
    description: "written after the first request",
    parameters: { type: "object", properties: {} },
  };
}

function notesIn(request: SeenRequest): SeenMessage[] {
  return request.messages.filter(
    (one) => one.source?.kind === "system" && one.source.label === TOOLS_CHANGED_SOURCE_LABEL,
  );
}

function notesInLedger(app: App, sessionId: string): MessageRow[] {
  return app.store.sessionMessages
    .listBySession(sessionId)
    .filter(
      (row) => row.source?.kind === "system" && row.source.label === TOOLS_CHANGED_SOURCE_LABEL,
    );
}

async function ask(live: Live, text: string): Promise<void> {
  const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
  live.push({ content: text });
  await ended;
}

describe("自动刷新那三档对前缀缓存的影响", () => {
  it("出厂档 inner-loop-start：内循环开头那一刷换了工具，两次请求的 tools 逐字节相同，历史多一条隐藏的工具变更消息", async () => {
    const { app, cwd, id, live } = await testbed();
    await ask(live, "第一句");
    expect(seen).toHaveLength(1);
    const frozen = app.store.sessionTools.get(id);

    expect(frozen?.sent.map((one) => one.name)).toEqual(live.agent.tools.map((one) => one.name));

    await writeTool(cwd, "late_inner");
    expect(live.agent.tools.map((one) => one.name)).not.toContain("late_inner");
    await ask(live, "第二句");

    expect(live.agent.tools.map((one) => one.name)).toContain("late_inner");
    expect(seen).toHaveLength(2);
    expect(seen[1]?.tools).toBe(seen[0]?.tools);

    const after = app.store.sessionTools.get(id);
    expect(after?.sent).toEqual(frozen?.sent);
    expect(after?.told).toEqual(toolsRecordOf(live.agent.tools));

    const notes = notesInLedger(app, id);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.role).toBe(AgentNS.Role.User);
    expect(notes[0]?.hidden).toBe(true);
    expect(notes[0]?.source).toEqual({ kind: "system", label: TOOLS_CHANGED_SOURCE_LABEL });
    expect(payloadOf(plain(notes[0]?.content))).toEqual({
      added: [newToolRecord("late_inner")],
      replaced: [],
      removed: [],
    });

    await ask(live, "第三句");
    expect(seen).toHaveLength(3);
    expect(seen[2]?.tools).toBe(seen[0]?.tools);
    const told = notesIn(seen[2] as SeenRequest);
    expect(told).toHaveLength(1);
    expect(told[0]?.role).toBe("user");
    expect(told[0]?.hidden).toBe(true);
    expect(told[0]?.source).toEqual({ kind: "system", label: TOOLS_CHANGED_SOURCE_LABEL });
  }, 60_000);

  it("outer-loop-start：外循环开头那一刷同样只追加那条消息，tools 不动", async () => {
    const { app, cwd, id, live } = await testbed("outer-loop-start");
    await ask(live, "第一句");
    expect(seen).toHaveLength(1);
    const frozen = app.store.sessionTools.get(id);

    await writeTool(cwd, "late_outer");
    await ask(live, "第二句");

    expect(live.agent.tools.map((one) => one.name)).toContain("late_outer");
    expect(seen).toHaveLength(2);
    expect(seen[1]?.tools).toBe(seen[0]?.tools);

    const note = notesIn(seen[1] as SeenRequest)[0];
    expect(note?.role).toBe("user");
    expect(note?.hidden).toBe(true);
    expect(note?.source).toEqual({ kind: "system", label: TOOLS_CHANGED_SOURCE_LABEL });
    expect(payloadOf(note?.content)).toEqual({
      added: [newToolRecord("late_outer")],
      replaced: [],
      removed: [],
    });

    await ask(live, "第三句");
    expect(seen[2]?.tools).toBe(seen[0]?.tools);
    expect(notesIn(seen[2] as SeenRequest)).toHaveLength(1);
    expect(notesInLedger(app, id)).toHaveLength(1);
    expect(app.store.sessionTools.get(id)?.sent).toEqual(frozen?.sent);
  }, 60_000);

  it("off：不刷 —— 手上没有新工具，也没有那条消息", async () => {
    const { app, cwd, id, live } = await testbed("off");
    await ask(live, "第一句");
    expect(seen).toHaveLength(1);
    const frozen = app.store.sessionTools.get(id);

    await writeTool(cwd, "late_off");
    await ask(live, "第二句");
    await ask(live, "第三句");

    expect(live.agent.tools.map((one) => one.name)).not.toContain("late_off");
    expect(seen).toHaveLength(3);
    expect(seen.every((one) => one.tools === seen[0]?.tools)).toBe(true);
    expect(seen.flatMap((one) => notesIn(one))).toEqual([]);
    expect(notesInLedger(app, id)).toEqual([]);

    expect(app.store.sessionTools.get(id)).toEqual(frozen);
  }, 60_000);
});
