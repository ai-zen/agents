/**
 * 会话中途工具变了：**请求里那一格不动**，变化靠一条追加的消息说（`dev-docs/ledger/TODO.md`
 * 第一节第 11 条，施工单 `.ai-zen/pm-reports/tools-frozen-plan.md`）。
 *
 * 六条判据对着六件事，每一条错了都会静默地灭掉前缀缓存、或者让模型拿着一份不存在的工具表干活：
 *
 * 1. reload（工具真变了）前后两次请求的 `tools` **逐字节相同** —— 这是这一笔的全部理由
 *（`TRD.md` §7：前缀缓存依赖同一段上下文的请求体逐字节相同）；
 * 2. 模型可见的 `messages` 尾部多一条 `hidden` 的 `user`（来源「工具变更」），正文那段 JSON 就是差额；
 * 3. 重启宿主之后同一段会话的 `tools` 仍逐字节相同 —— 冻结份落在库里，不是内存里（真 sqlite、换一个 `App`）；
 * 4. 工具没变的那次 reload **不追加**（同一件事只说一次）；
 * 5. 新会话：`sent` ＝ 当趟装配，没有差额消息（会话开头两份本来就是同一份）；
 * 6. 删掉的工具在 `removed` 里，照旧调它走 `onUnknownTool`（派发那一份随 reload 换，不受冻结影响）。
 *
 * 台面是真的 `App`（真装配、真 `Sessions`、真 `workspace.reload`），只有两样是替身：模型是一台
 * 进程内的（它把每一趟请求的 `tools` 与 `messages` 记下来），来源是一条注册在根上的（`app.sources`）——
 * 那几把工具由用例现改，因为盘上的用户工具改了文件也不会重跑模块顶层，改不出「同名而定义变了」那一档。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration, Tool } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type AppDeps, type Paths } from "../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { SqliteStore } from "../store/SqliteStore.js";
import type { MessageRow } from "../store/Store.js";
import type { Source } from "../workspace/Sources.js";
import { reloadWorkspace } from "../workspace/reload.js";
import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../test/bed.js";
import { TOOLS_CHANGED_SOURCE_LABEL, toolsRecordOf } from "./tools.js";

/** 假模型回的那一句 */
const REPLY = "假答复";

/** 一台替身收到的一趟请求：`tools` 那一格的字节，与那几句消息（角色、藏没藏、来源、正文） */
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
  /** 立着时下一趟交回一次对这把工具的调用（不立着就是一句正文） */
  callTool: undefined as string | undefined,
};

/** 内核问过的那几次「这把工具不存在，怎么回它」（`onUnknownTool` 那一档） */
const unknown: { readonly name: string; readonly available: readonly string[] }[] = [];

/** 一条消息的正文收成一个串（这几条用例的正文都是纯文本） */
function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

/** 一条消息的来源标签：`{ kind: "user" }` 那一档没有标签（它就是人说的话） */
function labelOf(source: AgentNS.MessageSource | undefined): string | undefined {
  return source === undefined || source.kind === "user" ? undefined : source.label;
}

/** 一台进程内的模型：把每一趟请求的 `tools` 与 `messages` 记下来 */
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
      // 整格原样序列化：判据① 比的就是这两个串一模一样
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

  // `run` 整段覆盖了，下面几格永远不会被调到 —— 交回一句说清的话，而不是空实现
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

/** 用例登记的那一族（`models[].family` 指到这里） */
const TOOLS_FAMILY = "test-tools-frozen";
MODEL_FAMILIES[TOOLS_FAMILY] = ToolsModel;

/** 一份配置：一条端点 + 一条模型 + 全局默认，三级都指着上面那台替身 */
const TOOLS_CONFIG = {
  version: 2,
  endpoints: [{ id: "tools-endpoint", baseUrl: "http://127.0.0.1:1/v1", apiKey: "tools-test" }],
  models: [
    {
      id: "tools-model",
      endpointId: "tools-endpoint",
      modelName: "tools-model",
      family: TOOLS_FAMILY,
    },
  ],
};

/** 这一趟装配报哪几把工具：来源只报这一份，`reload` 之后装配读到的就是它此刻的内容 */
let library: Tool[] = [];

/** 一把工具：声明三格 + 一个 `call`（这几条用例判的是定义那一半） */
function tool(name: string, description = `${name} does something`): Tool {
  return {
    name,
    description,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    call: async () => `${name} done`,
  };
}

/** 那一条来源：候选与实例化都读 {@link library} 此刻的内容 */
function librarySource(): Source {
  return {
    id: "tools-frozen-library",
    async discover(): Promise<void> {},
    candidates: () =>
      library.map((one) => ({ name: one.name, dimension: "tools" as const, tool: one })),
    instantiate: ({ names }) => library.filter((one) => names.includes(one.name)),
  };
}

/** 这一份用例起过的那几台：`afterEach` 逐个收干净 */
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

/** 一条定义文档：放行全部工具（要判的就是「装上了没有」） */
function definitionOf(): Record<string, unknown> {
  return {
    version: 2,
    id: "default",
    name: "Tools frozen testbed",
    messages: [{ role: "system", content: "You are the tools-frozen testbed assistant." }],
    permissions: {
      tools: { allow: ["*"] },
      skills: { allow: [] },
      mcps: { allow: [] },
      subagents: { allow: [] },
    },
  };
}

type Live = Awaited<ReturnType<App["sessions"]["wake"]>>;

interface Bench {
  readonly app: App;
  readonly paths: Paths;
  readonly workspaceId: string;
  /** 建一段人开的会话并唤醒它 */
  readonly open: () => Promise<{ readonly id: string; readonly live: Live }>;
}

/**
 * 一份台面：临时数据根 + 一条定义 + 一条用例自己的来源。
 * `database` 那一格选库：`memory` 是快的那一份，`sqlite` 真的落盘（用例③要换一个 `App` 读同一个文件）。
 */
async function bench(database: "memory" | "sqlite" = "memory"): Promise<Bench> {
  const root = await tempDir("agents-tools-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(join(paths.agentsDir, "default.json"), JSON.stringify(definitionOf()), "utf-8");

  const app = mount(paths, database);
  // 用例③ 要换一个 `App` 读同一个库：目录与库都归这一份管，收尾也由这一份收
  opened.push({ root, app });
  await boot(app);
  const workspaceId = app.workspaces.ensure(cwd).id;
  return {
    app,
    paths,
    workspaceId,
    open: async () => {
      const row = app.sessions.create({ workspaceId, agentId: "default" });
      // 名字自己起：自动起名会在这一批跑完之后另发一次请求，把「第几趟」搅乱
      app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
      return { id: row.id, live: await app.sessions.wake(row.id) };
    },
  };
}

/** 一份根（不加载）：`App` 一个字节都还没读；来源与 `onUnknownTool` 那一档在这一刻登记 */
function mount(paths: Paths, database: "memory" | "sqlite"): App {
  const deps: AppDeps = {
    store: database === "sqlite" ? new SqliteStore(paths.databaseFile) : new MemoryStore(),
    blobs: new MemoryBlobs(),
    settings: {
      read: async () => JSON.stringify({ defaultModel: "tools-model" }),
      write: async () => {},
    },
    paths,
    seed: testSeed(),
    log: { warn: () => undefined, error: () => undefined },
  };
  const app = new App(deps);
  app.sources.register(librarySource());
  // 未知工具那一档（用例⑥）：内核按「工具在不在」二选一派发，不存在的那一类只走这一个口。
  // 登记在唤醒之前：内核拿的是唤醒那一刻折出来的那一份钩子
  app.pipeline("unknownTool").use(async (ctx) => {
    unknown.push({
      name: ctx.toolCall.function?.name ?? "",
      available: ctx.availableTools.map((one) => one.name),
    });
    return `No such tool: ${ctx.toolCall.function?.name ?? ""}`;
  });
  return app;
}

/** 起一台根：偏好、清单、定义表各读一遍 */
async function boot(app: App): Promise<void> {
  seedCatalog(app, TOOLS_CONFIG);
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();
}

/** 一段会话此刻在库里的那几行（按序） */
function rowsOf(app: App, sessionId: string): MessageRow[] {
  return app.store.sessionMessages.listBySession(sessionId);
}

/** 正文里那段紧凑 JSON（说明那两句里没有 `{`，所以第一个就是它） */
function payloadOf(content: string | undefined): unknown {
  return JSON.parse((content ?? "").slice((content ?? "").indexOf("{")));
}

/** 那一格里的差额消息（按来源标签认，与 prompt/memory 那两条同一个认法） */
function notesIn(app: App, sessionId: string): MessageRow[] {
  return rowsOf(app, sessionId).filter((row) => labelOf(row.source) === TOOLS_CHANGED_SOURCE_LABEL);
}

/** 问一句并等这一轮答完 */
async function ask(live: Live, text: string): Promise<void> {
  const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
  live.push({ content: text });
  await ended;
}

describe("会话中途工具变了：请求里那一格不动，变化靠一条消息说", () => {
  it("① ② reload（工具真变了）前后：两次请求的 tools 逐字节相同，末尾多一条差额消息", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, workspaceId, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");
    expect(fixture.seen).toHaveLength(1);
    const frozen = toolsRecordOf(library);

    // 工具真变了：加一把、改一把的定义
    library = [tool("alpha", "alpha now takes a path"), tool("beta"), tool("gamma")];
    await reloadWorkspace(app, workspaceId);
    // 派发那一份随重装换（新工具当趟就能调），发出去那一份不动
    expect(live.agent.tools.map((one) => one.name)).toEqual(["alpha", "beta", "gamma"]);
    expect(live.agent.sentTools).toEqual(frozen);

    await ask(live, "第二句");
    expect(fixture.seen).toHaveLength(2);
    // ① 请求里那一格逐字节相同 —— 前缀从第 0 字节起仍然命中
    expect(fixture.seen[1]?.tools).toBe(fixture.seen[0]?.tools);
    expect(JSON.parse(fixture.seen[1]?.tools ?? "[]")).toEqual(
      frozen.map((one) => ({
        type: "function",
        function: { name: one.name, description: one.description, parameters: one.parameters },
      })),
    );

    // ② 模型可见的那一条：hidden 的 user（不是 system —— messages 面会把它抬到头部，前缀就从第 0 字节废了）
    const note = fixture.seen[1]?.messages.at(-2);
    expect(note?.role).toBe("user");
    expect(note?.hidden).toBe(true);
    expect(note?.label).toBe(TOOLS_CHANGED_SOURCE_LABEL);
    // 它排在第二句人话之前，而 AI 那一栏里它确实是最后一条新出现的
    expect(fixture.seen[1]?.messages.at(-1)?.content).toBe("第二句");
    // 内容 JSON 与差额一致：只列变化（alpha 换了定义、gamma 是新的，什么都没删）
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
    // 库里也落了（历史是权威，下一次唤醒照它装回来），游标前移到 live 那一份
    expect(notesIn(app, id)).toHaveLength(1);
    expect(app.store.sessionTools.get(id)).toEqual({
      sent: frozen,
      told: toolsRecordOf(library),
    });
  }, 30_000);

  it("③ 重启宿主之后：同一段会话的 tools 仍逐字节相同（冻结份落在库里）", async () => {
    library = [tool("alpha")];
    const { app, paths, open } = await bench("sqlite");
    const { id, live } = await open();
    await ask(live, "重启前那一句");
    const before = fixture.seen[0]?.tools;
    const frozen = toolsRecordOf(library);

    // 停机，然后往那几把里再加一把（重启之后那才是「此刻的装配」）
    await app.stop();
    app.store.close();
    library = [tool("alpha"), tool("delta")];

    const restarted = mount(paths, "sqlite");
    opened.push({ root: paths.dataRoot, app: restarted });
    await boot(restarted);
    // 那一格跟着库走：重启之后读回来的是同一份冻结份（不是重新装配出来的那一份）
    expect(restarted.store.sessionTools.get(id)).toEqual({ sent: frozen, told: frozen });

    fixture.seen = [];
    const again = await restarted.sessions.wake(id);
    // 睡着这段期间装配变了（多了一把 delta）：唤醒时补一句差额，请求里那一格不动
    expect(restarted.store.sessionTools.get(id)).toEqual({
      sent: frozen,
      told: toolsRecordOf(library),
    });
    await ask(again, "重启之后那一句");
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
    expect(notesIn(restarted, id)).toHaveLength(1);
  }, 30_000);

  it("④ 工具没变的那次 reload：不追加消息，也不改写冻结份", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, workspaceId, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");
    const rowsBefore = rowsOf(app, id);
    const recordBefore = app.store.sessionTools.get(id);

    // 同一个项目刷一遍，来源报的还是那两把（一个字节都没变）
    await reloadWorkspace(app, workspaceId);
    expect(rowsOf(app, id).map((row) => row.id)).toEqual(rowsBefore.map((row) => row.id));
    expect(live.agent.messages.map((message) => message.id)).toEqual(
      rowsBefore.map((row) => row.id),
    );
    expect(app.store.sessionTools.get(id)).toEqual(recordBefore);

    // 再问一句：请求里那一格照旧，也没有多出任何一条差额消息
    await ask(live, "第二句");
    expect(fixture.seen[1]?.tools).toBe(fixture.seen[0]?.tools);
    expect(
      (fixture.seen[1]?.messages ?? []).filter((one) => one.label === TOOLS_CHANGED_SOURCE_LABEL),
    ).toEqual([]);
    expect(notesIn(app, id)).toEqual([]);
  }, 30_000);

  it("⑤ 新会话：sent 就是当趟装配，没有差额消息（两份本来就是同一份）", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, open } = await bench();
    const { id, live } = await open();

    // 冻结份与已告知份都是这一刻装配出来的那一份，逐字节相同
    expect(app.store.sessionTools.get(id)).toEqual({
      sent: toolsRecordOf(library),
      told: toolsRecordOf(library),
    });

    await ask(live, "第一句");
    // 第一趟请求的 `tools` 就是那一份，历史里一条差额消息都没有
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
    expect(notesIn(app, id)).toEqual([]);
  }, 30_000);

  it("⑥ 删掉的工具在 removed 里，照旧调它走 onUnknownTool", async () => {
    library = [tool("alpha"), tool("beta")];
    const { app, workspaceId, open } = await bench();
    const { id, live } = await open();
    await ask(live, "第一句");

    // 删掉 beta：派发那一份跟着没，发出去那一份不动
    library = [tool("alpha")];
    await reloadWorkspace(app, workspaceId);
    expect(live.agent.tools.map((one) => one.name)).toEqual(["alpha"]);
    expect(live.agent.sentTools.map((one) => one.name)).toEqual(["alpha", "beta"]);
    expect(payloadOf(notesIn(app, id).at(-1)?.content as string | undefined)).toEqual({
      added: [],
      replaced: [],
      removed: ["beta"],
    });

    // 模型照着旧那条消息再调一次 beta：内核找不到实现 → `onUnknownTool`（插件那一档）
    fixture.callTool = "beta";
    await ask(live, "调那把没了的");
    expect(unknown).toEqual([{ name: "beta", available: ["alpha"] }]);
    // 那一轮真落成了一条工具结果：模型拿到的是 `onUnknownTool` 说的那一句
    const toolRow = rowsOf(app, id)
      .filter((row) => row.role === AgentNS.Role.Tool)
      .at(-1);
    expect(plain(toolRow?.content)).toBe("No such tool: beta");
  }, 30_000);

  /**
   * 差额消息是 `user`（messages 面才不把它抬到头部），而「末尾是 user」在装载那一处等于「有一句话
   * 还没有人答」（`Session` 的 `owesRound`）—— 两件事撞在同一格上，后果是**每次重启都白跑一轮**、
   * 答的还是宿主自己写的那段话。判据就是「请求一条都没发出去」，而人再说一句时它照旧搭那一趟发出去。
   */
  it("⑦ 差额消息是历史末尾时重启：不开新的一轮", async () => {
    library = [tool("alpha")];
    const { app, paths, workspaceId, open } = await bench("sqlite");
    const { id, live } = await open();
    await ask(live, "第一句");

    library = [tool("alpha"), tool("beta")];
    await reloadWorkspace(app, workspaceId);
    // 差额消息就是这一段历史的最后一条（人没再说话）
    expect(labelOf(rowsOf(app, id).at(-1)?.source)).toBe(TOOLS_CHANGED_SOURCE_LABEL);

    await app.stop();
    app.store.close();
    const restarted = mount(paths, "sqlite");
    opened.push({ root: paths.dataRoot, app: restarted });
    await boot(restarted);

    fixture.seen = [];
    const again = await restarted.sessions.wake(id);
    // 没有人欠它一个回答：等一会儿，一条请求都不该发出去
    await new Promise<void>((done) => setTimeout(done, 200));
    expect(fixture.seen).toEqual([]);
    expect(again.agent.state).toBe("idle");

    // 人再说一句才走：那条差额消息搭着这一趟发出去（排在那一句前面）
    await ask(again, "接着干");
    expect(fixture.seen).toHaveLength(1);
    const messages = fixture.seen[0]?.messages ?? [];
    expect(
      messages
        .map((one) => one.content)
        .slice(-2)
        .map((one) => one.startsWith("Tools changed")),
    ).toEqual([true, false]);
    expect(notesIn(restarted, id)).toHaveLength(1);
  }, 30_000);
});
