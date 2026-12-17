/**
 * 用户级记忆：`<数据根>/v2/memory/memory.md` 那一份 md，在**一段人开的新会话拿到它那份初始记忆那一刻**
 * 被读一次、当成一条隐藏的 system 消息落进那一段。
 *
 * 八条用例对着裁定里那七条与「用两段真实会话验一遍」：
 *
 * 1. 人开的新会话里就有一条：`role: system`、`hidden`、来源 `{ kind: "system", label: "记忆" }`，
 *    正文带路径、带「随时可以改、可以在旁边建子文件」那两句、带文件此刻的内容；
 * 2. 老会话不受文件改动影响：改完 `memory.md` 再唤醒它，记忆里还是建会话那一刻那一份（唤醒、重启、
 *    重开都不再读盘）；
 * 3. 改完之后新建的会话读得到新的那一份；
 * 4. 交接完成那一趟再注一次（`commitSwap` 换完记忆，接手的那一代手里是交接那一刻的 `memory.md`）；
 * 5. 三种不注入的：`child`（另一段会话开的）、`one-shot`（`runtime.agent.runOnce`）、`subagent`；
 * 6. 超 4096 字符：只注前 4096 个，正文里明说被截断；
 * 7. 文件不在：那一条照样注入（路径与用法都在），正文为空 —— 与「文件在但是空的」逐字相同；
 * 8. 两段真实会话：第一段用 `write` 工具把一样东西写进 `memory.md`，新开一段它读得到。
 *
 * 台面是真的 `App`（真 `Sessions`、真执行体、真工具），只有模型是一台进程内的替身：它把收到的
 * 每一趟请求记下来，并可以按用例要求交回一次工具调用（`write` 与子代理那一把）。
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type Paths } from "../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import type { MessageRow } from "../store/Store.js";
import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../test/bed.js";
import { builtinTools } from "../plugins/builtin-tools/index.js";
import { commitSwap } from "../plugins/handoff/Swap.js";
import { subAgents } from "../plugins/subagents/index.js";
import { runOneShot } from "./oneShot.js";

/** 替身回的那一句 */
const REPLY = "假答复";

/** 注入那一行的来源标签（`session/memory.ts` 的 `MEMORY_SOURCE_LABEL`）：界面按它说「宿主注入的」 */
const NOTE_SOURCE = { kind: "system", label: "记忆" };

/** 主文件的字符上限（裁定第五条） */
const MAX_CHARS = 4096;

/** 用例这一侧拿捏那台替身的手柄（模型由 `resolveModel` 按族名现造，用例手里没有它的引用） */
const fixture = {
  /** 每一趟请求体的那几条（角色 + 正文），按请求次序 */
  requests: [] as { role: string; content: string }[][],
  /** 下一趟要交回的那一次工具调用；交完就清掉（要再来一次得重新装） */
  call: undefined as { name: string; args: Record<string, unknown> } | undefined,
};

/** 一条消息的正文收成一个串：块数组那一支按文本段拼 */
function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

/** 一台进程内的模型：记下每一趟请求，按用例要求交回一次工具调用，其余时候回一句正文 */
class MemoryModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "memory-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    fixture.requests.push(
      request.messages.map((message) => ({ role: message.role, content: plain(message.content) })),
    );
    const call = fixture.call;
    if (call !== undefined) {
      fixture.call = undefined;
      yield {
        tool_calls: [
          {
            index: 0,
            id: `call-${fixture.requests.length}`,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          },
        ],
      };
      return;
    }
    yield { content: REPLY };
  }

  // `run` 整段覆盖了，下面几格永远不会被调到 —— 交回一句说清的话，而不是空实现
  protected formatBody(): unknown {
    throw new Error("MemoryModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("MemoryModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("MemoryModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

/** 用例登记的那一族（`models[].family` 指到这里） */
const MEMORY_FAMILY = "test-memory-notes";
MODEL_FAMILIES[MEMORY_FAMILY] = MemoryModel;

/** 一份配置：一条端点 + 一条模型 + 全局默认，三级都指着上面那台替身 */
const MEMORY_CONFIG = {
  version: 2,
  endpoints: [{ id: "memory-endpoint", baseUrl: "http://127.0.0.1:1/v1", apiKey: "memory-test" }],
  models: [
    {
      id: "memory-model",
      endpointId: "memory-endpoint",
      modelName: "memory-model",
      family: MEMORY_FAMILY,
    },
  ],
};

/** 这一份用例起过的那几台：`afterEach` 逐个收会话、删临时目录 */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  fixture.requests = [];
  fixture.call = undefined;
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

interface Bench {
  readonly app: App;
  readonly paths: Paths;
  readonly cwd: string;
  /** 把那一句写进 `memory.md`（目录不在就一起建出来） */
  readonly writeMemory: (text: string) => Promise<void>;
  /** 建一段人开的会话（`lineage === null`），交回它的 id */
  readonly newSession: () => string;
}

/** 一份台面：临时数据根（含一条助手定义与一条子代理定义）+ 真装配起来的根 */
async function bench(): Promise<Bench> {
  const root = await tempDir("agents-memory-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Memory testbed",
      messages: [{ role: "system", content: "You are the memory testbed assistant." }],
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
        subagents: { allow: ["*"] },
      },
    }),
    "utf-8",
  );
  // 子代理那一格：`subagent` 那一形状要真跑得起来，才验得了「它也没有那一条」
  await mkdir(paths.subAgentsDir, { recursive: true });
  await writeFile(
    join(paths.subAgentsDir, "sub-agent-default.json"),
    JSON.stringify({
      version: 2,
      id: "sub-agent-default",
      name: "Memory testbed sub-agent",
      messages: [
        { role: "system", content: "You are the memory testbed sub-agent." },
        { role: "user", content: "{{task}}" },
      ],
      function: {
        name: "sub_agent_default",
        description: "Run the testbed sub-agent.",
        parameters: {
          type: "object",
          properties: { task: { type: "string" } },
          required: ["task"],
        },
      },
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
        subagents: { deny: ["*"] },
      },
    }),
    "utf-8",
  );

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    // 偏好那几格住在 `settings.json`（`TRD.md` §18.3）：全局默认模型是设置
    settings: {
      read: async () => JSON.stringify({ defaultModel: "memory-model" }),
      write: async () => {},
    },
    paths,
    seed: testSeed(),
    log: { warn: () => undefined, error: () => undefined },
  });
  seedCatalog(app, MEMORY_CONFIG);
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();
  for (const plugin of [builtinTools, subAgents]) app.install(plugin);
  opened.push({ root, app });

  const workspace = app.workspaces.ensure(cwd);
  return {
    app,
    paths,
    cwd,
    writeMemory: async (text) => {
      await mkdir(join(paths.memoryFile, ".."), { recursive: true });
      await writeFile(paths.memoryFile, text, "utf-8");
    },
    newSession: () => {
      const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
      // 名字自己起：自动起名会在这一批跑完之后另发一次请求，把「第几趟」搅乱
      app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
      return row.id;
    },
  };
}

/** 一段会话此刻在库里的那几行（按序） */
function rowsOf(app: App, sessionId: string): MessageRow[] {
  return app.store.sessionMessages.listBySession(sessionId);
}

/** 库里那几条记忆消息（来源那一格认它：注入只这一处，交接之后也只在新那一份里有一条） */
function memoryRowsOf(app: App, sessionId: string): MessageRow[] {
  return rowsOf(app, sessionId).filter(
    (message) => message.source?.kind === "system" && message.source.label === NOTE_SOURCE.label,
  );
}

/** 一条消息的正文（这一步的正文都是纯文本） */
function textOf(message: { readonly content?: AgentNS.MessageContent } | undefined): string {
  return typeof message?.content === "string" ? message.content : "";
}

/** 等这一段回到 `idle`（这一轮跑完）：投一句话之后的等待都是它 */
async function idleAgain(app: App, sessionId: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const status = await app.sessions.statusOf(sessionId);
    if (status.found && status.alive && status.status === "idle") return;
    if (Date.now() > deadline) throw new Error(`等了 10s：会话「${sessionId}」还没回到 idle`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe("用户级记忆：一段人开的新会话拿到它那一份", () => {
  it("① 人开的新会话里有一条 hidden 的 system 消息：带路径、带用法那两句、带 memory.md 此刻的内容", async () => {
    const { app, paths, newSession, writeMemory } = await bench();
    await writeMemory("用户叫老王，做语音识别。");
    const sessionId = newSession();

    const notes = memoryRowsOf(app, sessionId);
    expect(notes).toHaveLength(1);
    const note = notes[0];
    expect(note?.role).toBe("system");
    expect(note?.hidden).toBe(true);
    expect(note?.source).toEqual(NOTE_SOURCE);
    expect(textOf(note)).toContain(paths.memoryFile);
    expect(textOf(note)).toContain("You can edit that file at any time");
    expect(textOf(note)).toContain("create more .md files next to it and reference them from that file");
    expect(textOf(note)).toContain("用户叫老王，做语音识别。");

    // 唤醒之后它就在这一段手里：定义那句提示词在前，它紧接在后面
    const live = await app.sessions.wake(sessionId);
    expect(live.agent.messages.map((message) => message.role)).toEqual(["system", "system"]);
    expect(textOf(live.agent.messages[1])).toContain("用户叫老王，做语音识别。");
    // 只唤醒不生一轮：末尾是 system 不是提问，模型一次都没有被叫到
    expect(fixture.requests).toHaveLength(0);
  }, 30_000);

  it("② 老会话不受文件改动影响：改完 memory.md 再唤醒它，手里还是建会话那一刻那一份", async () => {
    const { app, newSession, writeMemory } = await bench();
    await writeMemory("第一版记忆");
    const first = newSession();
    const live = await app.sessions.wake(first);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "老会话说一句" });
    await ended;

    // 关掉这一段、改文件、再唤醒：唤醒那一步照库里那一行装回来，不去盘上换一份新的
    await app.sessions.closeAll();
    await writeMemory("第二版记忆");
    const again = await app.sessions.wake(first);
    const note = again.agent.messages.find((message) => message.hidden === true);
    expect(textOf(note)).toContain("第一版记忆");
    expect(textOf(note)).not.toContain("第二版记忆");
    // 库里也只有一条：唤醒没有写出第二条
    expect(memoryRowsOf(app, first)).toHaveLength(1);
  }, 30_000);

  it("③ 改完之后新建的会话读得到新的那一份", async () => {
    const { app, newSession, writeMemory } = await bench();
    await writeMemory("第一版记忆");
    newSession();
    await writeMemory("第二版记忆");
    const second = newSession();

    const note = memoryRowsOf(app, second)[0];
    expect(textOf(note)).toContain("第二版记忆");
    expect(textOf(note)).not.toContain("第一版记忆");
  }, 30_000);

  it("④ 交接完成那一趟再注一次：接手的那一代手里是交接那一刻的 memory.md", async () => {
    const { app, newSession, writeMemory } = await bench();
    await writeMemory("建会话那一刻的版本");
    const sessionId = newSession();
    const live = await app.sessions.wake(sessionId);

    // 交接之前文件变了：换手那一趟读的是**这一刻**的那一份，不是建会话那一刻那一份
    await writeMemory("交接那一刻的版本");
    const outcome = commitSwap(app, {
      session: live,
      handoffPath: join(app.paths.generationDir, "handoff.md"),
    });

    // 换完的记忆是「模板 → 断点（只带文档路径）→ 记忆那一句」
    const messages = live.agent.messages;
    expect(messages.map((message) => message.role)).toEqual(["system", "system", "system"]);
    expect(textOf(messages[1])).toContain("handoff.md");
    const note = messages[2];
    expect(note?.hidden).toBe(true);
    expect(note?.source).toEqual(NOTE_SOURCE);
    expect(textOf(note)).toContain("交接那一刻的版本");
    expect(textOf(note)).not.toContain("建会话那一刻的版本");
    // 库里也是这一条：重启之后照它装回来
    expect(memoryRowsOf(app, sessionId).map(textOf)).toEqual([textOf(note)]);
    // 旧的那一条跟着旧记忆一起搬去存档会话（换手换的是整段）
    expect(textOf(memoryRowsOf(app, outcome.archivedSessionId)[0])).toContain("建会话那一刻的版本");
  }, 30_000);

  it("⑤ child / one-shot / subagent 三条路都没有那一条", async () => {
    const { app, paths, cwd, newSession, writeMemory } = await bench();
    await writeMemory("只有人开的会话看得到这一份");
    const parent = newSession();
    await app.sessions.wake(parent);

    // child：另一段会话开出来的子会话（形态是 `lineage !== null`）
    const child = app.sessions.create({
      workspaceId: app.sessions.row(parent)?.workspaceId ?? "",
      agentId: "default",
      lineage: parent,
    });
    expect(memoryRowsOf(app, child.id)).toEqual([]);
    const childLive = await app.sessions.wake(child.id);
    expect(childLive.agent.messages.map((message) => message.role)).toEqual(["system"]);

    // one-shot：`runtime.agent.runOnce` 那一路，不建会话行
    const once = await runOneShot(app, { cwd, agentId: "default", content: "说一句" });
    expect(JSON.stringify(once.messages)).not.toContain(paths.memoryFile);

    // subagent：父会话用工具委派出去的那一台
    fixture.requests = [];
    fixture.call = { name: "sub_agent_default", args: { task: "干一件活" } };
    const live = await app.sessions.wake(parent);
    live.push({ content: "派个子代理干活" });
    await idleAgain(app, parent);
    const delegated = fixture.requests.filter((messages) =>
      (messages[0]?.content ?? "").includes("memory testbed sub-agent"),
    );
    expect(delegated).toHaveLength(1);
    expect(JSON.stringify(delegated[0])).not.toContain(paths.memoryFile);
  }, 30_000);

  it("⑥ 超 4096 字符：只注前 4096 个字符，正文里明说被截断", async () => {
    const { app, newSession, writeMemory } = await bench();
    const body = "0123456789".repeat(500);
    await writeMemory(body);
    const sessionId = newSession();

    const note = textOf(memoryRowsOf(app, sessionId)[0]);
    expect(note).toContain(body.slice(0, MAX_CHARS));
    expect(note).not.toContain(body.slice(0, MAX_CHARS + 1));
    expect(note).toContain("truncated");
    expect(note).toContain(String(MAX_CHARS));
    expect(note).toContain("5000");
  }, 30_000);

  it("⑦ 文件不在：那一条照样注入（路径与用法都在），正文为空", async () => {
    const { app, paths, newSession, writeMemory } = await bench();
    // 什么都没有：那个目录也不在
    const absent = textOf(memoryRowsOf(app, newSession())[0]);
    expect(absent).toContain(paths.memoryFile);
    expect(absent).toContain("You can edit that file at any time");

    // 文件在、空的：与不在逐字相同 —— 正文为空就是这个意思
    await writeMemory("");
    expect(textOf(memoryRowsOf(app, newSession())[0])).toBe(absent);
  }, 30_000);

  it("⑧ 两段真实会话：第一段用 write 把一样东西写进 memory.md，新开一段读得到", async () => {
    const { app, paths, newSession, writeMemory } = await bench();
    await writeMemory("起初没有这一条");

    const first = newSession();
    const live = await app.sessions.wake(first);
    // 第一段的那一轮：模型调 `write` 把一样东西写进那个文件（路径就是注入进去的那一条）
    fixture.call = { name: "write", args: { path: paths.memoryFile, content: "用户偏好：回答用中文" } };
    live.push({ content: "记一件事" });
    await idleAgain(app, first);
    expect(await readFile(paths.memoryFile, "utf-8")).toContain("用户偏好：回答用中文");

    // 新开一段：它读得到那一条
    const second = newSession();
    expect(textOf(memoryRowsOf(app, second)[0])).toContain("用户偏好：回答用中文");
  }, 30_000);
});
