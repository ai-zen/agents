import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration, Tool } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type AppDeps, type Paths } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { SqliteStore } from "../sqlite-store/SqliteStore.js";
import { SqliteStorePlugin } from "../sqlite-store/index.js";
import type { MessageRow, Store } from "../../store/Store.js";
import type { Source } from "../workspace/Sources.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
import { commitSwap } from "../handoff/Swap.js";
import { TOOLS_CHANGED_SOURCE_LABEL, toolsRecordOf } from "./tools.js";

const REPLY = "假答复";

interface Seen {
  readonly tools: string;
  readonly messages: readonly {
    readonly role: string;
    readonly hidden?: boolean;
    readonly label?: string;
    readonly content: string;
  }[];
}

const fixture = {
  seen: [] as Seen[],

  callTool: undefined as string | undefined,
};

const unknown: { readonly name: string; readonly available: readonly string[] }[] = [];

function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

function labelOf(source: AgentNS.MessageSource | undefined): string | undefined {
  return source === undefined || source.kind === "user" ? undefined : source.label;
}

class ToolsModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "tools-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    fixture.seen.push({
      tools: JSON.stringify(request.tools),
      messages: request.messages.map((message) => ({
        role: message.role,
        hidden: message.hidden,
        label: labelOf(message.source),
        content: plain(message.content),
      })),
    });
    const name = fixture.callTool;
    if (name !== undefined) {
      fixture.callTool = undefined;
      yield {
        tool_calls: [
          {
            index: 0,
            id: `call-${fixture.seen.length}`,
            type: "function",
            function: { name, arguments: JSON.stringify({}) },
          },
        ],
      };
      return;
    }
    yield { content: REPLY };
  }

  protected formatBody(): unknown {
    throw new Error("ToolsModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("ToolsModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("ToolsModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const TOOLS_FAMILY = "test-tools-frozen";
MODEL_FAMILIES[TOOLS_FAMILY] = ToolsModel;

const TOOLS_CONFIG = {
  version: 2,
  endpoints: [{ id: "tools-endpoint", base_url: "http://127.0.0.1:1/v1", api_key: "tools-test" }],
  text_models: [
    {
      id: "tools-model",
      endpoint_id: "tools-endpoint",
      model_name: "tools-model",
      family: TOOLS_FAMILY,
    },
  ],
};

let library: Tool[] = [];

function tool(name: string, description = `${name} does something`): Tool {
  return {
    name,
    description,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    call: async () => `${name} done`,
  };
}

function librarySource(): Source {
  return {
    id: "tools-frozen-library",
    async discover(): Promise<void> {},
    candidates: () =>
      library.map((one) => ({ name: one.name, dimension: "tools" as const, tool: one })),
    instantiate: ({ names }) => library.filter((one) => names.includes(one.name)),
  };
}

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  fixture.seen = [];
  fixture.callTool = undefined;
  unknown.length = 0;
  library = [];
  for (const one of opened.splice(0)) {
    await one.app.stop().catch(() => undefined);
    await rm(one.root, { recursive: true, force: true });
  }
});

function definitionOf(): Record<string, unknown> {
  return {
    version: 2,
    id: "default",
    name: "Tools frozen testbed",
    messages: [{ role: "system", content: "You are the tools-frozen testbed assistant." }],
    custom: true,
    permissions: {
      tools: { allow: ["*"] },
      skills: { allow: [] },
      mcps: { allow: [] },
    },
  };
}

type Live = Awaited<ReturnType<App["sessions"]["wake"]>>;

interface Bench {
  readonly app: App;
  readonly paths: Paths;
  readonly workspace_id: string;

  readonly open: () => Promise<{ readonly id: string; readonly live: Live }>;
}

async function bench(database: "memory" | "sqlite" = "memory"): Promise<Bench> {
  const root = await tempDir("agents-tools-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(join(paths.agentsDir, "default.json"), JSON.stringify(definitionOf()), "utf-8");

  const { app, store } = await mount(paths, database);

  opened.push({ root, app });
  await boot(app, store);
  const workspace_id = (await app.workspaces.ensure(cwd)).id;
  return {
    app,
    paths,
    workspace_id,
    open: async () => {
      const row = await app.sessions.create({ workspace_id, agent_id: "default" });

      await app.sessions.patch(row.id, { name: `会话 ${row.id}`, name_source: "user" });
      return { id: row.id, live: await app.sessions.wake(row.id) };
    },
  };
}

async function mount(
  paths: Paths,
  database: "memory" | "sqlite",
): Promise<{ readonly app: App; readonly store: Store }> {
  const deps: AppDeps = {
    without: ["sqlite-store", "file-blobs", "search"],
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  };
  await writeSettings(paths, JSON.stringify({ default_model: "tools-model" }));
  const store: Store =
    database === "sqlite" ? await SqliteStore.open(paths.databaseFile) : new MemoryStore();
  const app = new App(deps);
  app.use(
    database === "sqlite"
      ? new SqliteStorePlugin(store as SqliteStore)
      : new MemoryStorePlugin(store as MemoryStore),
  );
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.sources.register(librarySource());

  app.pipeline("unknownTool", async (ctx) => {
    unknown.push({
      name: ctx.tool_call.function?.name ?? "",
      available: ctx.available_tools.map((one) => one.name),
    });
    return `No such tool: ${ctx.tool_call.function?.name ?? ""}`;
  });
  await seedCatalog(paths, TOOLS_CONFIG);
  return { app, store };
}

async function boot(app: App, store: Store): Promise<void> {
  await app.start();
}

async function rowsOf(app: App, session_id: string): Promise<MessageRow[]> {
  return await app.store.sessionMessages.listBySession(session_id);
}

function payloadOf(content: string | undefined): unknown {
  return JSON.parse((content ?? "").slice((content ?? "").indexOf("{")));
}

async function notesIn(app: App, session_id: string): Promise<MessageRow[]> {
  return (await rowsOf(app, session_id)).filter(
    (row) => labelOf(row.source) === TOOLS_CHANGED_SOURCE_LABEL,
  );
}

async function ask(live: Live, text: string): Promise<void> {
  const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
  await live.push({ content: text });
  await ended;
}

describe("会话中途工具变了：请求里那一格不动，变化靠一条消息说", () => {
  it("① ② reload（工具真变了）前后：两次请求的 tools 逐字节相同，末尾多一条差额消息", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, workspace_id, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");
    expect(fixture.seen).toHaveLength(1);
    const frozen = toolsRecordOf(library);

    library = [tool("alpha", "alpha now takes a path"), tool("beta"), tool("gamma")];
    await app.workspaces.reload(workspace_id);

    expect(live.agent.tools.map((one) => one.name)).toEqual(["alpha", "beta", "gamma"]);
    expect(live.agent.sent_tools).toEqual(frozen);

    await ask(live, "第二句");
    expect(fixture.seen).toHaveLength(2);

    expect(fixture.seen[1]?.tools).toBe(fixture.seen[0]?.tools);
    expect(JSON.parse(fixture.seen[1]?.tools ?? "[]")).toEqual(
      frozen.map((one) => ({
        type: "function",
        function: { name: one.name, description: one.description, parameters: one.parameters },
      })),
    );

    const note = fixture.seen[1]?.messages.at(-2);
    expect(note?.role).toBe("user");
    expect(note?.hidden).toBe(true);
    expect(note?.label).toBe(TOOLS_CHANGED_SOURCE_LABEL);

    expect(fixture.seen[1]?.messages.at(-1)?.content).toBe("第二句");

    expect(payloadOf(note?.content)).toEqual({
      added: [
        {
          name: "gamma",
          description: "gamma does something",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
      replaced: [
        {
          name: "alpha",
          description: "alpha now takes a path",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
      removed: [],
    });

    expect(await notesIn(app, id)).toHaveLength(1);
    expect(await app.store.sessionTools.get(id)).toEqual({
      sent: frozen,
      told: toolsRecordOf(library),
    });
  }, 30_000);

  it("③ 重启宿主之后：同一段会话的 tools 仍逐字节相同（冻结份落在库里）", async () => {
    library = [tool("alpha")];
    const { app, paths, open } = await bench("sqlite");
    const { id, live } = await open();
    await ask(live, "重启前那句话");
    const before = fixture.seen[0]?.tools;
    const frozen = toolsRecordOf(library);

    await app.stop();
    library = [tool("alpha"), tool("delta")];

    const { app: restarted, store: restartedStore } = await mount(paths, "sqlite");
    opened.push({ root: paths.dataRoot, app: restarted });
    await boot(restarted, restartedStore);

    expect(await restarted.store.sessionTools.get(id)).toEqual({ sent: frozen, told: frozen });

    fixture.seen = [];
    const again = await restarted.sessions.wake(id);

    expect(await restarted.store.sessionTools.get(id)).toEqual({
      sent: frozen,
      told: toolsRecordOf(library),
    });
    await ask(again, "重启之后那句话");
    expect(fixture.seen[0]?.tools).toBe(before);
    const note = fixture.seen[0]?.messages.at(-2);
    expect(note?.hidden).toBe(true);
    expect(note?.label).toBe(TOOLS_CHANGED_SOURCE_LABEL);
    expect(payloadOf(note?.content)).toEqual({
      added: [
        {
          name: "delta",
          description: "delta does something",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
      replaced: [],
      removed: [],
    });
    expect(await notesIn(restarted, id)).toHaveLength(1);
  }, 30_000);

  it("④ 工具没变的那次 reload：不追加消息，也不改写冻结份", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, workspace_id, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");
    const rowsBefore = await rowsOf(app, id);
    const recordBefore = await app.store.sessionTools.get(id);

    await app.workspaces.reload(workspace_id);
    expect((await rowsOf(app, id)).map((row) => row.id)).toEqual(rowsBefore.map((row) => row.id));
    expect(live.agent.messages.map((message) => message.id)).toEqual(
      rowsBefore.map((row) => row.id),
    );
    expect(await app.store.sessionTools.get(id)).toEqual(recordBefore);

    await ask(live, "第二句");
    expect(fixture.seen[1]?.tools).toBe(fixture.seen[0]?.tools);
    expect(
      (fixture.seen[1]?.messages ?? []).filter((one) => one.label === TOOLS_CHANGED_SOURCE_LABEL),
    ).toEqual([]);
    expect(await notesIn(app, id)).toEqual([]);
  }, 30_000);

  it("⑤ 新会话：sent 就是当趟装配，没有差额消息（两份本来就是同一份）", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, open } = await bench();
    const { id, live } = await open();

    expect(await app.store.sessionTools.get(id)).toEqual({
      sent: toolsRecordOf(library),
      told: toolsRecordOf(library),
    });

    await ask(live, "第一句");

    expect(fixture.seen[0]?.tools).toBe(
      JSON.stringify(
        toolsRecordOf(library).map((one) => ({
          type: "function",
          function: { name: one.name, description: one.description, parameters: one.parameters },
        })),
      ),
    );
    expect(
      (fixture.seen[0]?.messages ?? []).filter((one) => one.label === TOOLS_CHANGED_SOURCE_LABEL),
    ).toEqual([]);
    expect(await notesIn(app, id)).toEqual([]);
  }, 30_000);

  it("⑥ 删掉的工具在 removed 里，照旧调它走 onUnknownTool", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, workspace_id, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");

    library = [tool("alpha")];
    await app.workspaces.reload(workspace_id);
    expect(live.agent.tools.map((one) => one.name)).toEqual(["alpha"]);
    expect(live.agent.sent_tools.map((one) => one.name)).toEqual(["alpha", "beta"]);
    expect(payloadOf((await notesIn(app, id)).at(-1)?.content as string | undefined)).toEqual({
      added: [],
      replaced: [],
      removed: ["beta"],
    });

    fixture.callTool = "beta";
    await ask(live, "调那把不见了的工具");
    expect(unknown).toEqual([{ name: "beta", available: ["alpha"] }]);

    const toolRow = (await rowsOf(app, id)).filter((row) => row.role === AgentNS.Role.Tool).at(-1);
    expect(plain(toolRow?.content)).toBe("No such tool: beta");
  }, 30_000);

  it("⑦ 差额消息是历史末尾时重启：不开新的一轮", async () => {
    library = [tool("alpha")];
    const { app, paths, workspace_id, open } = await bench("sqlite");
    const { id, live } = await open();
    await ask(live, "第一句");

    library = [tool("alpha"), tool("beta")];
    await app.workspaces.reload(workspace_id);

    expect(labelOf((await rowsOf(app, id)).at(-1)?.source)).toBe(TOOLS_CHANGED_SOURCE_LABEL);

    await app.stop();
    const { app: restarted, store: restartedStore } = await mount(paths, "sqlite");
    opened.push({ root: paths.dataRoot, app: restarted });
    await boot(restarted, restartedStore);

    fixture.seen = [];
    const again = await restarted.sessions.wake(id);

    await new Promise<void>((done) => setTimeout(done, 200));
    expect(fixture.seen).toEqual([]);
    expect(again.agent.state).toBe("idle");

    await ask(again, "接着干");
    expect(fixture.seen).toHaveLength(1);
    const messages = fixture.seen[0]?.messages ?? [];
    expect(
      messages
        .map((one) => one.content)
        .slice(-2)
        .map((one) => one.startsWith("Tools changed")),
    ).toEqual([true, false]);
    expect(await notesIn(restarted, id)).toHaveLength(1);
  }, 30_000);
});

describe("交接换手（swap）：冻结的工具清单跟着换成当前这一份", () => {
  it("交接后 sent 与 sent_tools 都是当前工具，下一轮请求带新描述且没有工具变更消息", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, paths, workspace_id, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");

    library = [tool("alpha", "alpha 现在要路径"), tool("beta"), tool("gamma")];
    await app.workspaces.reload(workspace_id);
    expect(live.agent.sent_tools.map((one) => one.name)).toEqual(["alpha", "beta"]);
    expect(await notesIn(app, id)).toHaveLength(1);

    await commitSwap(app, { session: live, handoffPath: join(paths.dataRoot, "handoff.md") });
    const current = toolsRecordOf(library);
    expect(await app.store.sessionTools.get(id)).toEqual({ sent: current, told: current });
    expect(live.agent.sent_tools).toEqual(current);

    fixture.seen = [];
    await ask(live, "接着干");
    expect(fixture.seen).toHaveLength(1);
    expect(JSON.parse(fixture.seen[0]?.tools ?? "[]")).toEqual(
      current.map((one) => ({
        type: "function",
        function: { name: one.name, description: one.description, parameters: one.parameters },
      })),
    );
    const messages = fixture.seen[0]?.messages ?? [];
    expect(messages.map((one) => one.label)).not.toContain(TOOLS_CHANGED_SOURCE_LABEL);
    expect(await notesIn(app, id)).toEqual([]);
  }, 30_000);
});

describe("工具变更的两种模式：hint（默认，增量提示）与 refresh（强制刷新冻结清单）", () => {
  it('⑧ workspace.reload 传 tool_change: "refresh"：工具栏直接换成当前清单，不追加差额消息', async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, workspace_id, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");

    library = [tool("alpha", "alpha now takes a path"), tool("gamma")];
    await app.workspaces.reload(workspace_id, { tool_change: "refresh" });

    expect(live.agent.sent_tools.map((one) => one.name)).toEqual(["alpha", "gamma"]);
    expect(await app.store.sessionTools.get(id)).toEqual({
      sent: toolsRecordOf(library),
      told: toolsRecordOf(library),
    });
    expect(await notesIn(app, id)).toEqual([]);

    await ask(live, "第二句");
    expect(JSON.parse(fixture.seen[1]?.tools ?? "[]")).toEqual(
      toolsRecordOf(library).map((one) => ({
        type: "function",
        function: { name: one.name, description: one.description, parameters: one.parameters },
      })),
    );
    expect(
      (fixture.seen[1]?.messages ?? []).filter((one) => one.label === TOOLS_CHANGED_SOURCE_LABEL),
    ).toEqual([]);
  }, 30_000);

  it("⑨ restart 的 tool_change：缺省仍冻结清单 + 差额消息；refresh 换成当前清单", async () => {
    library = [tool("alpha")];
    const { app, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");

    library = [tool("alpha"), tool("beta")];
    const hinted = await app.sessions.restart(id);
    expect(hinted?.agent.sent_tools.map((one) => one.name)).toEqual(["alpha"]);
    expect(await notesIn(app, id)).toHaveLength(1);
    expect(payloadOf((await notesIn(app, id))[0]?.content as string | undefined)).toEqual({
      added: [
        {
          name: "beta",
          description: "beta does something",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
      replaced: [],
      removed: [],
    });

    library = [tool("alpha"), tool("beta"), tool("gamma")];
    const refreshed = await app.sessions.restart(id, { tool_change: "refresh" });
    expect(refreshed?.agent.sent_tools.map((one) => one.name)).toEqual(["alpha", "beta", "gamma"]);
    expect(await app.store.sessionTools.get(id)).toEqual({
      sent: toolsRecordOf(library),
      told: toolsRecordOf(library),
    });
    expect(await notesIn(app, id)).toHaveLength(1);

    fixture.seen = [];
    await ask(refreshed!, "第二句");
    expect(
      JSON.parse(fixture.seen[0]?.tools ?? "[]").map(
        (one: { function: { name: string } }) => one.function.name,
      ),
    ).toEqual(["alpha", "beta", "gamma"]);
    expect(await notesIn(app, id)).toHaveLength(1);
  }, 30_000);

  it("⑩ 改助手定义（权限收窄）触发的重启用强制刷新：新工具栏进下一次请求，不追加差额消息", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");
    expect(
      JSON.parse(fixture.seen[0]?.tools ?? "[]").map(
        (one: { function: { name: string } }) => one.function.name,
      ),
    ).toEqual(["alpha", "beta"]);

    await app.agents.update("default", {
      permissions: { tools: { allow: ["alpha"] }, skills: { allow: [] }, mcps: { allow: [] } },
    });
    const restarted = await app.sessions.get(id);
    expect(restarted?.agent.tools.map((one) => one.name)).toEqual(["alpha"]);
    expect(restarted?.agent.sent_tools.map((one) => one.name)).toEqual(["alpha"]);
    expect(await app.store.sessionTools.get(id)).toEqual({
      sent: toolsRecordOf([tool("alpha")]),
      told: toolsRecordOf([tool("alpha")]),
    });
    expect(await notesIn(app, id)).toEqual([]);

    fixture.seen = [];
    await ask(restarted!, "第二句");
    expect(
      JSON.parse(fixture.seen[0]?.tools ?? "[]").map(
        (one: { function: { name: string } }) => one.function.name,
      ),
    ).toEqual(["alpha"]);
  }, 30_000);
});
