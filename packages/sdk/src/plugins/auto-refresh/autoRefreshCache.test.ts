/**
 * 自动刷新那三档对**前缀缓存**的影响：走 `auto-refresh` 那条真路量一遍（`dev-docs/ledger/TODO.md`
 * 第一节第 13 条）。
 *
 * 第 11 条那条用例（`session/tools.test.ts` ①②）是直接叫 `reloadWorkspace` 验的。生产里那一趟多半不是
 * 人点出来的，而是这一颗插件在内循环 / 外循环开头叫的 —— 两处走的都是 `reloadWorkspace`，可叫它的那一拍
 * 落在请求拼好之前还是之后不一样：内循环那一档挂在 `onInnerLoopStart` 上，而这一趟请求的 `messages`
 * 与 `tools` 在派发钩子之前就拼好了（`Agent.innerLoops` 的 `buildInnerLoopContext`）。
 *
 * 三档各钉一条，判据只有一条：**两次请求的 `tools` 那一格逐字节相同**（`TRD.md` §1.3）——
 * 那一格只要动了一个字节，前缀从那儿往后全部作废，而这件事不报错，只出现在账单上。
 *
 * 1. 出厂档 `inner-loop-start`：内循环开头那一刷把新工具装进 `agent.tools`，下一趟请求的 `tools`
 *    仍逐字节相同，历史里多一条 hidden 的 `user`（来源「工具变更」）；
 * 2. `outer-loop-start`：外循环开头那一刷同样只追加那条消息，`tools` 不动；
 * 3. `off`：不刷 —— 手上没有新工具，也就没有那条消息，`sent` / `told` 一格都没动。
 *
 * 台面与同目录的 `autoRefresh.test.ts` 相同（真 `App`、真来源、真盘上的工具文件），只是这一条要发真
 * 请求：模型换成一台进程内的替身（它把每一趟请求的 `tools` 与 `messages` 记下来），助手定义自己写一份
 * （放行全部工具），端点指着一个没人听的地址 —— 一次都不出网。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../../modules/models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../modules/models/registry.js";
import { TOOLS_CHANGED_SOURCE_LABEL, toolsRecordOf } from "../../modules/session/tools.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../../test/bed.js";
import { builtinTools } from "../builtin-tools/index.js";
import { mcp } from "../mcp/index.js";
import { skills } from "../skills/index.js";
import { userTools } from "../user-tools/index.js";
import { autoRefresh } from "./index.js";

/** 替身回的那一句 */
const REPLY = "假答复";

/** 替身收到的一句消息：角色、藏没藏、来源、正文 */
interface SeenMessage {
  readonly role: string;
  readonly hidden?: boolean;
  readonly source?: AgentNS.MessageSource;
  readonly content: string;
}

/** 替身收到的一趟请求：`tools` 那一格的字节，与那几句消息 */
interface SeenRequest {
  readonly tools: string;
  readonly messages: readonly SeenMessage[];
}

const seen: SeenRequest[] = [];

/** 一条消息的正文收成一个串（这几条用例的正文都是纯文本） */
function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

/** 正文里那段紧凑 JSON（那两句说明里没有 `{`，所以第一个就是它） */
function payloadOf(content: string | undefined): unknown {
  const text = content ?? "";
  return JSON.parse(text.slice(text.indexOf("{")));
}

/** 一台进程内的模型：把每一趟请求的 `tools` 与 `messages` 记下来，然后回一句正文 */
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
      // 整格原样序列化：判据比的就是这两个串一模一样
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

  // `run` 整段覆盖了，下面几格永远不会被调到 —— 交回一句说清的话，而不是空实现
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

/** 用例登记的那一族（`models[].family` 指到这里） */
const CACHE_FAMILY = "test-auto-refresh-cache";
MODEL_FAMILIES[CACHE_FAMILY] = CacheModel;

/** 一份配置：一条端点 + 一条模型，模型指着上面那台替身 */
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

/** 起过的那几台：`afterEach` 逐个收干净（先收会话再删目录，收尾那一步还要往数据根上写） */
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

/**
 * 一份台面：临时数据根、一条放行全部工具的助手定义、一段唤醒了的会话。
 *
 * `cell` 是盘上那一格 `autoRefreshTools`：`undefined` 就是「设置文件里没有这一格」（出厂那一档）。
 * 那一格走 `AppDeps.settings` 那个读写口（`settings.json`），项目那一层没有文件，所以合出来的就是
 * 这一份。
 */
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

  // 这一条用例只读设置那一份（写口是个空壳）：`defaultModel` 与那一档都在它里面
  const settingsText = JSON.stringify({
    defaultModel: "cache-model",
    ...(cell === undefined ? {} : { autoRefreshTools: cell }),
  });

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    settings: { read: async () => settingsText, write: async () => {} },
    paths,
    // 出厂清单由用例自己交一份最小的（`testSeed`）：用例不依赖产品那份默认实现
    seed: testSeed(),
    // 装配每拒一把工具都会写一行：这几条判的不是那句话，静默掉免得把真失败淹了
    log: { warn: () => undefined, error: () => undefined },
  });
  seedCatalog(app, CACHE_CONFIG);
  // 装的是「发现得出来源的那几颗 + 被测的这一颗」：用户工具那两层目录必须有来源读，否则刷多少遍也
  // 看不见新文件；`mcp` 那一颗也与同目录那份台面一样装着
  for (const plugin of [builtinTools, userTools, skills, mcp, autoRefresh]) {
    app.install(plugin);
  }
  await app.start();
  opened.push({ root, app });

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "all-tools" });
  // 名字自己起：自动起名会在这一批跑完之后另发一次请求，把「第几趟」搅乱
  app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
  const live = await app.sessions.wake(row.id);
  return { app, cwd, id: row.id, live };
}

/** 往 `<cwd>/.agents/tools/` 里写一把新工具：用户那两层目录里近的那一层 */
async function writeTool(cwd: string, name: string): Promise<void> {
  await mkdir(join(cwd, ".agents", "tools"), { recursive: true });
  await writeFile(
    join(cwd, ".agents", "tools", `${name}.mjs`),
    `export default {\n  name: ${JSON.stringify(name)},\n  description: "written after the first request",\n  parameters: { type: "object", properties: {} },\n  async call() {\n    return ${JSON.stringify(name)};\n  },\n};\n`,
    "utf-8",
  );
}

/** 那一把工具在账上该长成的样子（`writeTool` 写下去的那三格） */
function newToolRecord(name: string): unknown {
  return {
    name,
    description: "written after the first request",
    parameters: { type: "object", properties: {} },
  };
}

/** 一趟请求里那几条差额消息（按来源认，与 `session/tools.test.ts` 同一个认法） */
function notesIn(request: SeenRequest): SeenMessage[] {
  return request.messages.filter(
    (one) => one.source?.kind === "system" && one.source.label === TOOLS_CHANGED_SOURCE_LABEL,
  );
}

/** 库里那几行差额消息（同上，只是读的是历史本身） */
function notesInLedger(app: App, sessionId: string): MessageRow[] {
  return app.store.sessionMessages
    .listBySession(sessionId)
    .filter(
      (row) => row.source?.kind === "system" && row.source.label === TOOLS_CHANGED_SOURCE_LABEL,
    );
}

/** 问一句并等这一轮答完 */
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
    // 冻结份就是这一段会话此刻发出去的那一份
    expect(frozen?.sent.map((one) => one.name)).toEqual(live.agent.tools.map((one) => one.name));

    // 往项目里放一把新工具：这一刷该由自动刷新叫起来，不是人点的 reload
    await writeTool(cwd, "late_inner");
    expect(live.agent.tools.map((one) => one.name)).not.toContain("late_inner");
    await ask(live, "第二句");

    // 自动刷新真走了那条路：装配的那一份随重装换了，而发出去的那一份没动
    expect(live.agent.tools.map((one) => one.name)).toContain("late_inner");
    expect(seen).toHaveLength(2);
    expect(seen[1]?.tools).toBe(seen[0]?.tools);
    // 账上那两格：`sent` 一个字节没动，`told` 前移到新装配
    const after = app.store.sessionTools.get(id);
    expect(after?.sent).toEqual(frozen?.sent);
    expect(after?.told).toEqual(toolsRecordOf(live.agent.tools));

    // 历史尾部多了一条 hidden 的 user（来源「工具变更」），正文是那一次差额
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

    // 模型下一趟真看得见那一条，而 `tools` 仍旧逐字节相同（同一条判据，读的是请求体那一份）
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
    // 这一档那一刷排在拼这一趟请求之前，所以那条消息当趟就发出去了
    const note = notesIn(seen[1] as SeenRequest)[0];
    expect(note?.role).toBe("user");
    expect(note?.hidden).toBe(true);
    expect(note?.source).toEqual({ kind: "system", label: TOOLS_CHANGED_SOURCE_LABEL });
    expect(payloadOf(note?.content)).toEqual({
      added: [newToolRecord("late_outer")],
      replaced: [],
      removed: [],
    });

    // 同一件事只说一次：再问一句不多一条，`tools` 也不动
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
    // 两格都没动：没有哪一份工具定义变过
    expect(app.store.sessionTools.get(id)).toEqual(frozen);
  }, 60_000);
});
