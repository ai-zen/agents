import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type Paths } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
import { BuiltinToolsPlugin } from "../builtin-tools/index.js";
import { commitSwap } from "../handoff/Swap.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

const REPLY = "假答复";

const NOTE_SOURCE = { kind: "system", label: "memory" };

const MAX_CHARS = 4096;

const fixture = {
  requests: [] as { role: string; content: string }[][],

  call: undefined as { name: string; args: Record<string, unknown> } | undefined,
};

function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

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

const MEMORY_FAMILY = "test-memory-notes";
MODEL_FAMILIES[MEMORY_FAMILY] = MemoryModel;

const MEMORY_CONFIG = {
  version: 2,
  endpoints: [{ id: "memory-endpoint", base_url: "http://127.0.0.1:1/v1", api_key: "memory-test" }],
  text_models: [
    {
      id: "memory-model",
      endpoint_id: "memory-endpoint",
      model_name: "memory-model",
      family: MEMORY_FAMILY,
    },
  ],
};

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

  readonly writeMemory: (text: string) => Promise<void>;

  readonly newSession: () => Promise<string>;
}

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
      custom: true,
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
      },
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ default_model: "memory-model" }));

  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  await seedCatalog(paths, MEMORY_CONFIG);
  app.use(new BuiltinToolsPlugin());
  await app.start();
  opened.push({ root, app });

  const workspace = await app.workspaces.ensure(cwd);
  return {
    app,
    paths,
    cwd,
    writeMemory: async (text) => {
      await mkdir(join(paths.memoryFile, ".."), { recursive: true });
      await writeFile(paths.memoryFile, text, "utf-8");
    },
    newSession: async () => {
      const row = await app.sessions.create({
        workspace_id: workspace.id,
        agent_id: "default",
      });

      await app.sessions.patch(row.id, { name: `会话 ${row.id}`, name_source: "user" });
      return row.id;
    },
  };
}

async function rowsOf(app: App, session_id: string): Promise<MessageRow[]> {
  return await app.store.sessionMessages.listBySession(session_id);
}

async function memoryRowsOf(app: App, session_id: string): Promise<MessageRow[]> {
  return (await rowsOf(app, session_id)).filter(
    (message) => message.source?.kind === "system" && message.source.label === NOTE_SOURCE.label,
  );
}

function textOf(message: { readonly content?: AgentNS.MessageContent } | undefined): string {
  return typeof message?.content === "string" ? message.content : "";
}

async function idleAgain(app: App, session_id: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const status = await app.sessions.statusOf(session_id);
    if (status.found && status.alive && status.status === "idle") return;
    if (Date.now() > deadline) throw new Error(`等了 10s：会话「${session_id}」还没回到 idle`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe("用户级记忆：一段人开的新会话拿到它那一份", () => {
  it("① 人开的新会话里有一条 hidden 的 system 消息：带路径、带用法那两句、带 memory.md 此刻的内容", async () => {
    const { app, paths, newSession, writeMemory } = await bench();
    await writeMemory("用户叫老王，做语音识别。");
    const session_id = await newSession();

    const notes = await memoryRowsOf(app, session_id);
    expect(notes).toHaveLength(1);
    const note = notes[0];
    expect(note?.role).toBe("system");
    expect(note?.hidden).toBe(true);
    expect(note?.source).toEqual(NOTE_SOURCE);
    expect(textOf(note)).toContain(paths.memoryFile);
    expect(textOf(note)).toContain("You can edit that file at any time");
    expect(textOf(note)).toContain(
      "create more .md files next to it and reference them from that file",
    );
    expect(textOf(note)).toContain("用户叫老王，做语音识别。");

    const live = await app.sessions.wake(session_id);
    expect(live.agent.messages.map((message) => message.role)).toEqual([
      "system",
      "system",
      "system",
    ]);
    expect(textOf(live.agent.messages[1])).toContain("用户叫老王，做语音识别。");
    expect(textOf(live.agent.messages[2])).toBe(`Your session id is ${session_id}.`);

    expect(fixture.requests).toHaveLength(0);
  }, 30_000);

  it("② 老会话不受文件改动影响：改完 memory.md 再唤醒它，手里还是建会话那一刻那一份", async () => {
    const { app, newSession, writeMemory } = await bench();
    await writeMemory("第一版记忆");
    const first = await newSession();
    const live = await app.sessions.wake(first);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await live.push({ content: "老会话说一句" });
    await ended;

    await app.sessions.closeAll();
    await writeMemory("第二版记忆");
    const again = await app.sessions.wake(first);
    const note = again.agent.messages.find((message) => message.hidden === true);
    expect(textOf(note)).toContain("第一版记忆");
    expect(textOf(note)).not.toContain("第二版记忆");

    expect(await memoryRowsOf(app, first)).toHaveLength(1);
  }, 30_000);

  it("③ 改完之后新建的会话读得到新的那一份", async () => {
    const { app, newSession, writeMemory } = await bench();
    await writeMemory("第一版记忆");
    await newSession();
    await writeMemory("第二版记忆");
    const second = await newSession();

    const note = (await memoryRowsOf(app, second))[0];
    expect(textOf(note)).toContain("第二版记忆");
    expect(textOf(note)).not.toContain("第一版记忆");
  }, 30_000);

  it("④ 交接完成那一趟再注一次：接手的那一代手里是交接那一刻的 memory.md", async () => {
    const { app, newSession, writeMemory } = await bench();
    await writeMemory("建会话那一刻的版本");
    const session_id = await newSession();
    const live = await app.sessions.wake(session_id);

    await writeMemory("交接那一刻的版本");
    const outcome = await commitSwap(app, {
      session: live,
      handoffPath: join(app.paths.generationDir, "handoff.md"),
    });

    const messages = live.agent.messages;
    expect(messages.map((message) => message.role)).toEqual([
      "system",
      "system",
      "system",
      "system",
    ]);
    expect(textOf(messages[1])).toContain("handoff.md");
    const note = messages[2];
    expect(note?.hidden).toBe(true);
    expect(note?.source).toEqual(NOTE_SOURCE);
    expect(textOf(note)).toContain("交接那一刻的版本");
    expect(textOf(note)).not.toContain("建会话那一刻的版本");
    expect(textOf(messages[3])).toBe(`Your session id is ${session_id}.`);

    expect((await memoryRowsOf(app, session_id)).map(textOf)).toEqual([textOf(note)]);

    expect(textOf((await memoryRowsOf(app, outcome.archived_session_id))[0])).toContain(
      "建会话那一刻的版本",
    );
  }, 30_000);

  it("⑤ child / one-shot 两条路都没有那一条", async () => {
    const { app, paths, cwd, newSession, writeMemory } = await bench();
    await writeMemory("只有人开的会话看得到这份记忆");
    const parent = await newSession();
    await app.sessions.wake(parent);

    const child = await app.sessions.create({
      workspace_id: (await app.sessions.row(parent))?.workspace_id ?? "",
      agent_id: "default",
      lineage: parent,
    });
    expect(await memoryRowsOf(app, child.id)).toEqual([]);
    const childLive = await app.sessions.wake(child.id);
    expect(childLive.agent.messages.map((message) => message.role)).toEqual(["system", "system"]);
    expect(textOf(childLive.agent.messages[1])).toBe(`Your session id is ${child.id}.`);

    const once = await app.sessions.runOnce({ cwd, agent_id: "default", content: "说一句" });
    expect(JSON.stringify(once.messages)).not.toContain(paths.memoryFile);
    expect(JSON.stringify(once.messages)).not.toContain(parent);
  }, 30_000);

  it("㉚ 子会话交接换手也拿不到那一条：接手的那一代只有断点，没有记忆", async () => {
    const { app, newSession, writeMemory } = await bench();
    await writeMemory("只有人开的会话看得到这份记忆");
    const parent = await newSession();
    await app.sessions.wake(parent);

    const child = await app.sessions.create({
      workspace_id: (await app.sessions.row(parent))?.workspace_id ?? "",
      agent_id: "default",
      lineage: parent,
    });
    const live = await app.sessions.wake(child.id);
    const handoffPath = join(app.paths.generationDir, "handoff.md");

    await commitSwap(app, { session: live, handoffPath });

    expect(live.agent.messages.map((message) => message.role)).toEqual([
      "system",
      "system",
      "system",
    ]);
    expect(textOf(live.agent.messages[1])).toBe(handoffPath);
    expect(textOf(live.agent.messages[2])).toBe(`Your session id is ${child.id}.`);
    expect(JSON.stringify(live.agent.messages)).not.toContain("只有人开的会话看得到这份记忆");
    expect(await memoryRowsOf(app, child.id)).toEqual([]);
  }, 30_000);

  it("⑥ 超 4096 字符：只注前 4096 个字符，正文里明说被截断", async () => {
    const { app, newSession, writeMemory } = await bench();
    const body = "0123456789".repeat(500);
    await writeMemory(body);
    const session_id = await newSession();

    const note = textOf((await memoryRowsOf(app, session_id))[0]);
    expect(note).toContain(body.slice(0, MAX_CHARS));
    expect(note).not.toContain(body.slice(0, MAX_CHARS + 1));
    expect(note).toContain("truncated");
    expect(note).toContain(String(MAX_CHARS));
    expect(note).toContain("5000");
  }, 30_000);

  it("⑦ 文件不在：那一条照样注入（路径与用法都在），正文为空", async () => {
    const { app, paths, newSession, writeMemory } = await bench();

    const absent = textOf((await memoryRowsOf(app, await newSession()))[0]);
    expect(absent).toContain(paths.memoryFile);
    expect(absent).toContain("You can edit that file at any time");

    await writeMemory("");
    expect(textOf((await memoryRowsOf(app, await newSession()))[0])).toBe(absent);
  }, 30_000);

  it("⑧ 两段真实会话：第一段用 write 把一样东西写进 memory.md，新开一段读得到", async () => {
    const { app, paths, newSession, writeMemory } = await bench();
    await writeMemory("起初没有这条记录");

    const first = await newSession();
    const live = await app.sessions.wake(first);

    fixture.call = {
      name: "write",
      args: { path: paths.memoryFile, content: "用户偏好：回答用中文" },
    };
    await live.push({ content: "记一件事" });
    await idleAgain(app, first);
    expect(await readFile(paths.memoryFile, "utf-8")).toContain("用户偏好：回答用中文");

    const second = await newSession();
    expect(textOf((await memoryRowsOf(app, second))[0])).toContain("用户偏好：回答用中文");
  }, 30_000);
});
