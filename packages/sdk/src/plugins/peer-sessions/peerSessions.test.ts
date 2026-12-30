import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration, Tool } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import {
  pathsUnder,
  tempDir,
  testSeed,
  toolContext,
  until,
  seedCatalog,
  writeSettings,
} from "../../../test/bed.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  UPDATE_SESSION_TOOL,
} from "../session/peers/names.js";
import { createPeerSessionTools } from "./peerSessionTools.js";
import { PeerSessionsPlugin } from "./index.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

const REPLY = "下级把活干完了";

const replying = {
  calls: 0,

  silent: false,
};

class ReplyingModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "replying";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    _request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    replying.calls += 1;
    if (replying.silent) return;
    yield { content: REPLY };
  }

  protected formatBody(): unknown {
    throw new Error("ReplyingModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("ReplyingModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("ReplyingModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const REPLY_FAMILY = "test-replying-peers";
MODEL_FAMILIES[REPLY_FAMILY] = ReplyingModel;

const REPLY_CONFIG = {
  version: 2,
  endpoints: [{ id: "replying", base_url: "http://127.0.0.1:1/v1", api_key: "peers-test" }],
  text_models: [
    { id: "replying", endpoint_id: "replying", model_name: "replying", family: REPLY_FAMILY },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];

let warns: string[] = [];

afterEach(async () => {
  replying.calls = 0;
  replying.silent = false;
  warns = [];
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

async function bench(withPeerTools = false): Promise<{
  readonly app: App;
  readonly cwd: string;

  readonly workspace_id: string;

  readonly parent: string;
}> {
  const root = await tempDir("agents-peers-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Peers testbed",
      messages: [{ role: "system", content: "You are the peers testbed assistant." }],
      custom: true,
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
      },
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ default_model: "replying" }));

  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: {
      info: (line) => warns.push(line),
      warn: (line) => warns.push(line),
      error: () => undefined,
    },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  await seedCatalog(paths, REPLY_CONFIG);
  if (withPeerTools) app.use(new PeerSessionsPlugin());
  await app.start();
  opened.push({ root, app });

  const workspace = await app.workspaces.ensure(cwd);
  const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });

  await app.sessions.patch(row.id, { name: "上级会话", name_source: "user" });
  await app.sessions.wake(row.id);
  return { app, cwd, workspace_id: workspace.id, parent: row.id };
}

async function rowsOf(app: App, session_id: string): Promise<MessageRow[]> {
  return await app.store.sessionMessages.listBySession(session_id);
}

async function answersOf(app: App, session_id: string): Promise<MessageRow[]> {
  return (await rowsOf(app, session_id)).filter(
    (message) => message.role === "assistant" && message.content === REPLY,
  );
}

async function arrivalsOf(app: App, session_id: string): Promise<MessageRow[]> {
  return (await rowsOf(app, session_id)).filter((message) => message.source?.kind === "agent");
}

function saysAnswer(row: MessageRow | undefined, label: string): boolean {
  return row?.source?.kind === "agent" && row.source.label === label && row.content === REPLY;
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

async function settle(): Promise<void> {
  await new Promise((done) => setTimeout(done, 200));
}

async function delegate(app: App, cwd: string, parent: string, label = "干活的"): Promise<string> {
  const tool = createPeerSessionTools(app).find((one) => one.name === CREATE_SESSION_TOOL);
  if (tool === undefined) throw new Error("`create_session` 没有造出来");
  const created = await tool.call(
    { prompt: "把那件活干了", label },
    toolContext({ cwd, session_id: parent }),
  );
  const answer = JSON.parse(String(created)) as { session_id?: string; rejected?: string };
  if (answer.session_id === undefined) throw new Error(`下级没开出来：${String(created)}`);
  return answer.session_id;
}

async function post(
  app: App,
  cwd: string,
  from: string,
  to: string,
  content: string,
): Promise<Record<string, unknown>> {
  const tool = createPeerSessionTools(app).find((one) => one.name === POST_MESSAGE_TOOL);
  if (tool === undefined) throw new Error("`post_message` 没有造出来");
  const sent = await tool.call({ session_id: to, content }, toolContext({ cwd, session_id: from }));
  return JSON.parse(String(sent)) as Record<string, unknown>;
}

describe("下级答完之后，那条回答自己回到创建它的那段会话", () => {
  it("下级答完一轮：那条回答落进上级的历史，同一条回答不再投第二遍，正文一样的第二句照样要投", async () => {
    const { app, cwd, parent } = await bench();

    const child = await delegate(app, cwd, parent);
    await until(async () => (await answersOf(app, child)).length === 1, "下级答完第一句");

    await until(async () => (await arrivalsOf(app, parent)).length === 1, "上级收到下级那一句回答");
    const arrival = (await arrivalsOf(app, parent))[0];
    expect(saysAnswer(arrival, "干活的")).toBe(true);
    expect(arrival?.source).toEqual({ kind: "agent", label: "干活的" });

    await until(async () => (await answersOf(app, parent)).length === 1, "上级答完那一轮");

    replying.silent = true;
    const quiet = await post(app, cwd, parent, child, "再说一句，但不用说话");
    expect(quiet).toMatchObject({ accepted: true, owned: true });
    await idleAgain(app, child);
    await settle();
    expect(await arrivalsOf(app, parent)).toHaveLength(1);
    expect(warns).toEqual([]);

    replying.silent = false;
    const again = await post(app, cwd, parent, child, "再答一句");
    expect(again).toMatchObject({ accepted: true, owned: true });
    await until(async () => (await answersOf(app, child)).length === 2, "下级答完第二句");
    await until(async () => (await arrivalsOf(app, parent)).length === 2, "上级收到第二句");
    expect(saysAnswer((await arrivalsOf(app, parent))[1], "干活的")).toBe(true);
  });

  it("上级用 `read_session_status` 照样看得见它答了什么（这一问只是观测，不是等）", async () => {
    const { app, cwd, parent } = await bench();

    const child = await delegate(app, cwd, parent);
    await until(async () => (await answersOf(app, child)).length === 1, "下级答完第一句");
    await until(async () => (await arrivalsOf(app, parent)).length === 1, "上级收到下级那一句回答");

    const status = createPeerSessionTools(app).find((one) => one.name === READ_SESSION_STATUS_TOOL);
    if (status === undefined) throw new Error("`read_session_status` 没有造出来");
    const answer = JSON.parse(
      String(await status.call({ session_id: child }, toolContext({ cwd, session_id: parent }))),
    ) as { found: boolean; label: string; lastMessage: string | null };

    expect(answer.found).toBe(true);
    expect(answer.label).toBe("干活的");

    expect(answer.lastMessage).toBe(REPLY);

    await settle();
    expect((await answersOf(app, child)).length).toBe(1);
    expect(await arrivalsOf(app, parent)).toHaveLength(1);
  });

  it("不是子会话（`lineage === null`）不往上投：投给这样一段，回音不会回来", async () => {
    const { app, cwd, workspace_id, parent } = await bench();

    const other = await app.sessions.create({ workspace_id, agent_id: "default" });
    await app.sessions.patch(other.id, { name: "另一段会话", name_source: "user" });
    await app.sessions.wake(other.id);

    const sent = await post(app, cwd, parent, other.id, "说句话");
    expect(sent).toMatchObject({ accepted: true, owned: false });
    await until(async () => (await answersOf(app, other.id)).length === 1, "那个会话答完一句");
    await settle();

    expect(await arrivalsOf(app, parent)).toEqual([]);
    expect(await app.store.sessionInbox.listBySession(parent)).toEqual([]);

    expect(warns).toEqual([]);
  });

  it("这一轮没有文本回答（只调了工具）不投，也不记日志", async () => {
    const { app, cwd, parent } = await bench();

    replying.silent = true;
    const child = await delegate(app, cwd, parent);
    await idleAgain(app, child);
    await settle();

    expect(await arrivalsOf(app, parent)).toEqual([]);
    expect(warns).toEqual([]);
  });

  it("上级不在：不抛，只记一行英文 warn", async () => {
    const { app, cwd, parent } = await bench();

    const child = await delegate(app, cwd, parent);
    await until(async () => (await answersOf(app, child)).length === 1, "下级答完第一句");

    await app.sessions.delete(parent);

    const live = await app.sessions.wake(child);
    await live.push({ content: "上级已经不在了，这句话还答不答" });
    await until(async () => (await answersOf(app, child)).length === 2, "下级又答了一句");

    await until(
      () => warns.some((line) => line.includes("was not delivered to its owner")),
      "那一行 warn",
    );
    const missed = warns.filter((line) => line.includes("was not delivered to its owner"));
    expect(missed).toHaveLength(1);
    expect(missed[0]).toContain(child);
    expect(missed[0]).toContain(parent);
    expect(missed[0]).toContain("gone");
  });

  it("有人值守的子会话不往父会话投回答：值守解除之后照旧投", async () => {
    const { app, cwd, workspace_id, parent } = await bench();
    const child = await app.sessions.create({ workspace_id, agent_id: "default", lineage: parent });
    await app.sessions.patch(child.id, { name: "有人守着的", name_source: "user" });
    const live = await app.sessions.wake(child.id);
    const controller = new AbortController();
    await app.sessions.setAttended(child.id, true, controller.signal);

    await live.push({ content: "第一句" });
    await until(async () => (await answersOf(app, child.id)).length === 1, "下级答完第一句");
    await settle();
    expect(await arrivalsOf(app, parent)).toEqual([]);

    await app.sessions.setAttended(child.id, false, controller.signal);
    await live.push({ content: "第二句" });
    await until(async () => (await answersOf(app, child.id)).length === 2, "下级答完第二句");
    await until(
      async () => (await arrivalsOf(app, parent)).length === 1,
      "值守解除后上级收到那句回答",
    );
    expect(saysAnswer((await arrivalsOf(app, parent))[0], "有人守着的")).toBe(true);
    expect(warns).toEqual([]);
  });

  it("attend_silences_reply 关掉时，值守中的子会话照常把回答投回父会话", async () => {
    const { app, cwd, workspace_id, parent } = await bench();
    const child = await app.sessions.create({ workspace_id, agent_id: "default", lineage: parent });
    await app.sessions.patch(child.id, { name: "有人守着的", name_source: "user" });
    await app.settings.write("attend_silences_reply", false);
    const live = await app.sessions.wake(child.id);
    const controller = new AbortController();
    await app.sessions.setAttended(child.id, true, controller.signal);

    await live.push({ content: "第一句" });
    await until(
      async () => (await arrivalsOf(app, parent)).length === 1,
      "值守中上级照常收到那句回答",
    );
    expect(saysAnswer((await arrivalsOf(app, parent))[0], "有人守着的")).toBe(true);
  });

  it("`post_message` 的回执说清那一段是不是我开的：两支的回音不一样", async () => {
    const { app, cwd, workspace_id, parent } = await bench();

    const child = await delegate(app, cwd, parent);
    await until(async () => (await arrivalsOf(app, parent)).length === 1, "上级收到下级那一句回答");
    const mine = await post(app, cwd, parent, child, "再补一句：换个说法");
    expect(mine).toMatchObject({ accepted: true, owned: true });
    expect(String(mine.hint)).toContain("its answer comes back to me on its own");

    const owner = await app.sessions.create({ workspace_id, agent_id: "default" });
    await app.sessions.patch(owner.id, { name: "开它的那个会话", name_source: "user" });
    await app.sessions.wake(owner.id);
    const sibling = await app.sessions.create({
      workspace_id,
      agent_id: "default",
      lineage: owner.id,
    });
    await app.sessions.patch(sibling.id, { name: "别人开的", name_source: "user" });
    await app.sessions.wake(sibling.id);

    const theirs = await post(app, cwd, parent, sibling.id, "说句话");
    expect(theirs).toMatchObject({ accepted: true, owned: false });
    expect(String(theirs.hint)).toContain("nothing comes back to me on its own");

    await until(
      async () => (await arrivalsOf(app, owner.id)).length === 1,
      "开它的那个会话收到它那句回答",
    );
    await settle();
    expect(saysAnswer((await arrivalsOf(app, owner.id))[0], "别人开的")).toBe(true);
    expect((await arrivalsOf(app, parent)).filter((row) => saysAnswer(row, "别人开的"))).toEqual(
      [],
    );
    expect((await arrivalsOf(app, parent)).every((row) => saysAnswer(row, "干活的"))).toBe(true);
  });
});

describe("不限层：子会话也能开子会话", () => {
  it("子会话形态的装配清单里照样有 `create_session`，与人类建的那一段逐名相同", async () => {
    const { app, cwd } = await bench(true);
    const row = await app.workspaces.ensure(cwd);
    const workspace = await app.workspaces.open(row.id);
    const permissions = { tools: { allow: ["*"] }, skills: { allow: [] }, mcps: { allow: [] } };
    const model = { input: ["text"] as ("text" | "image" | "file")[], tools: true };

    const child = await workspace.assembly({ model, permissions, shape: "child" });
    const human = await workspace.assembly({ model, permissions, shape: "human" });

    const names = child.tools.map((tool) => tool.name);
    expect(names).toContain(CREATE_SESSION_TOOL);

    expect(names).toEqual(human.tools.map((tool) => tool.name));
    expect(child.report.filter((one) => one.why === "excluded")).toEqual([]);
  });

  it("四代同堂：每一层的血缘指着开它的那一段，最深那一句回答只回到它的直接上级", async () => {
    const { app, cwd, parent } = await bench();

    const child = await delegate(app, cwd, parent, "子会话");
    await until(async () => (await answersOf(app, child)).length === 1, "子会话答完第一句");
    await until(
      async () => (await arrivalsOf(app, parent)).some((row) => saysAnswer(row, "子会话")),
      "根收到子会话那句回答",
    );

    const grandchild = await delegate(app, cwd, child, "孙会话");

    const great = await delegate(app, cwd, grandchild, "曾孙");

    expect((await app.sessions.viewOf(child)).lineage).toBe(parent);
    expect((await app.sessions.viewOf(grandchild)).lineage).toBe(child);
    expect((await app.sessions.viewOf(great)).lineage).toBe(grandchild);

    await until(
      async () => (await arrivalsOf(app, grandchild)).some((row) => saysAnswer(row, "曾孙")),
      "孙会话收到曾孙那句回答",
    );

    expect((await arrivalsOf(app, parent)).filter((row) => saysAnswer(row, "曾孙"))).toEqual([]);
    expect((await arrivalsOf(app, child)).filter((row) => saysAnswer(row, "曾孙"))).toEqual([]);
    expect(warns).toEqual([]);
  });
});

interface AgentIdSchema {
  readonly type?: unknown;
  readonly enum?: unknown;
  readonly description?: unknown;
}

function createSessionToolOf(app: App): Tool {
  const tool = createPeerSessionTools(app).find((one) => one.name === CREATE_SESSION_TOOL);
  if (tool === undefined) throw new Error("`create_session` 没有造出来");
  return tool;
}

function agentIdSchemaOf(tool: Tool): AgentIdSchema {
  const parameters = tool.parameters as {
    readonly properties?: Readonly<Record<string, AgentIdSchema>>;
  };
  return parameters.properties?.agent_id ?? {};
}

describe("`create_session` 的 `agent_id` 枚举当前已加载的 agent 定义", () => {
  it('enum 列着当前每一条定义的 id 与 null，type 仍是 ["string","null"]，没有重复', async () => {
    const { app } = await bench();
    const schema = agentIdSchemaOf(createSessionToolOf(app));

    expect(schema.type).toEqual(["string", "null"]);

    const choices = schema.enum as unknown[];
    expect(choices).toEqual([...app.agents.list().map((one) => one.id), null]);
    expect(choices).toEqual(["default", null]);
    expect(choices.at(-1)).toBeNull();
    expect(new Set(choices).size).toBe(choices.length);
  });

  it("新增或删掉一条定义后，再读 `parameters` 就跟着变（不是写死的一份）", async () => {
    const { app } = await bench();
    const tool = createSessionToolOf(app);
    expect(agentIdSchemaOf(tool).enum).toEqual(["default", null]);

    await app.agents.create({
      id: "extra",
      name: "另一条定义",
      messages: [{ role: "system", content: "你是另一条定义。" }],
    });
    const added = agentIdSchemaOf(tool).enum as unknown[];
    expect(added).toEqual(["default", "extra", null]);
    expect(added).toEqual([...app.agents.list().map((one) => one.id), null]);
    expect(new Set(added).size).toBe(added.length);

    await app.agents.remove("extra");
    expect(agentIdSchemaOf(tool).enum).toEqual(["default", null]);
  });
});

describe("`create_session` 的 agent_id 描述、agent_id 校验与 cwd 工作区", () => {
  it("agent_id 参数描述逐行列出已加载定义的描述；没描述写 No description；增删定义跟着变", async () => {
    const { app, cwd, parent } = await bench();
    const tool = createSessionToolOf(app);
    const descOf = (): string =>
      String((agentIdSchemaOf(tool) as { description?: unknown }).description ?? "");

    expect(descOf()).toContain("Agent descriptions:\n  - default: No description");

    await app.agents.create({
      id: "extra",
      name: "Extra",
      description: "Handles extra work.",
      messages: [{ role: "system", content: "你是 extra。" }],
      model_id: "replying",
    });
    expect(descOf()).toContain(
      "Agent descriptions:\n  - default: No description\n  - extra: Handles extra work.",
    );

    const created = JSON.parse(
      String(
        await tool.call(
          { prompt: "干一点活", agent_id: "extra", label: "指定助手" },
          toolContext({ cwd, session_id: parent }),
        ),
      ),
    ) as { session_id?: string };
    expect((await app.sessions.list()).find((row) => row.id === created.session_id)?.agent_id).toBe(
      "extra",
    );

    await app.agents.remove("extra");
    expect(descOf()).not.toContain("extra");
  });

  it("显式传不存在的 agent_id：被拒 agent-missing，不建会话", async () => {
    const { app, cwd, workspace_id, parent } = await bench();
    const tool = createSessionToolOf(app);
    const before = (await app.sessions.list(workspace_id)).length;

    const answer = JSON.parse(
      String(
        await tool.call(
          { prompt: "随便干点", agent_id: "ghost", label: "ghost" },
          toolContext({ cwd, session_id: parent }),
        ),
      ),
    ) as { rejected?: string; hint?: string };

    expect(answer.rejected).toBe("agent-missing");
    expect(answer.hint).toContain("agent_id");
    expect((await app.sessions.list(workspace_id)).length).toBe(before);
  });

  it("cwd：相对本会话工作区解析；已有目录建工作区、同目录复用；不传沿用本会话工作区", async () => {
    const { app, cwd, workspace_id, parent } = await bench();
    await mkdir(join(cwd, "sub"), { recursive: true });
    const tool = createSessionToolOf(app);

    const first = JSON.parse(
      String(
        await tool.call(
          { prompt: "在那干", cwd: "sub", label: "子目录" },
          toolContext({ cwd, session_id: parent }),
        ),
      ),
    ) as { session_id?: string };
    const firstRow = (await app.sessions.list()).find((row) => row.id === first.session_id);
    expect(firstRow?.workspace_id).not.toBe(workspace_id);
    expect((await app.workspaces.row(firstRow!.workspace_id))?.cwd).toBe(join(cwd, "sub"));
    expect(await app.workspaces.list()).toHaveLength(2);

    const again = JSON.parse(
      String(
        await tool.call(
          { prompt: "再去一趟", cwd: join(cwd, "sub"), label: "复用" },
          toolContext({ cwd, session_id: parent }),
        ),
      ),
    ) as { session_id?: string };
    expect(
      (await app.sessions.list()).find((row) => row.id === again.session_id)?.workspace_id,
    ).toBe(firstRow!.workspace_id);
    expect(await app.workspaces.list()).toHaveLength(2);

    const same = JSON.parse(
      String(
        await tool.call(
          { prompt: "留在本工作区", label: "原地" },
          toolContext({ cwd, session_id: parent }),
        ),
      ),
    ) as { session_id?: string };
    expect(
      (await app.sessions.list()).find((row) => row.id === same.session_id)?.workspace_id,
    ).toBe(workspace_id);
  });

  it("cwd 不是存在的目录：被拒 workspace-missing，不建工作区也不建会话", async () => {
    const { app, cwd, workspace_id, parent } = await bench();
    const tool = createSessionToolOf(app);
    const before = (await app.sessions.list(workspace_id)).length;

    const answer = JSON.parse(
      String(
        await tool.call(
          { prompt: "去没有的地方", cwd: "no-such-dir", label: "坏路径" },
          toolContext({ cwd, session_id: parent }),
        ),
      ),
    ) as { rejected?: string };

    expect(answer.rejected).toBe("workspace-missing");
    expect((await app.sessions.list(workspace_id)).length).toBe(before);
    expect(await app.workspaces.list()).toHaveLength(1);
  });
});

async function update(
  app: App,
  cwd: string,
  from: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const tool = createPeerSessionTools(app).find((one) => one.name === UPDATE_SESSION_TOOL);
  if (tool === undefined) throw new Error("`update_session` 没有造出来");
  const answer = await tool.call(args, toolContext({ cwd, session_id: from }));
  return JSON.parse(String(answer)) as Record<string, unknown>;
}

describe("update_session：改名称与血缘", () => {
  it("改名称：写入 name，name_source 记 user；自动命名之后不会把它盖回去", async () => {
    const { app, cwd, parent } = await bench();
    const child = await delegate(app, cwd, parent, "干活的");

    const answer = await update(app, cwd, parent, { session_id: child, name: "干活的·改名" });

    expect(answer.found).toBe(true);
    expect(answer.name).toBe("干活的·改名");
    const row = await app.sessions.row(child);
    expect(row?.name).toBe("干活的·改名");
    expect(row?.name_source).toBe("user");
    expect(String(answer.hint)).toContain("user-chosen");
  });

  it("换爹：lineage 指到另一段，之后的回答投给新的父会话，post_message 也算 owned", async () => {
    const { app, cwd, parent } = await bench();
    const child = await delegate(app, cwd, parent, "过继的");
    await until(async () => (await answersOf(app, child)).length === 1, "子会话答完第一句");
    await until(
      async () => (await arrivalsOf(app, parent)).some((row) => saysAnswer(row, "过继的")),
      "亲爹先收到第一句",
    );

    const adopter = (
      await app.sessions.create({
        workspace_id: (await app.sessions.row(parent))!.workspace_id,
      })
    ).id;
    const answer = await update(app, cwd, parent, { session_id: child, lineage: adopter });

    expect(answer.lineage).toBe(adopter);
    expect((await app.sessions.row(child))?.lineage).toBe(adopter);
    expect((await post(app, cwd, adopter, child, "再说一句")).owned).toBe(true);
    expect((await post(app, cwd, parent, child, "再说一句")).owned).toBe(false);
  });

  it("升格为主会话：lineage 写成 null，之后不再自动回投", async () => {
    const { app, cwd, parent } = await bench();
    const child = await delegate(app, cwd, parent, "升格的");
    await until(async () => (await arrivalsOf(app, parent)).length >= 1, "亲爹先收到一句");

    const before = (await arrivalsOf(app, parent)).length;
    const answer = await update(app, cwd, parent, { session_id: child, lineage: null });

    expect(answer.lineage).toBeNull();
    expect((await app.sessions.row(child))?.lineage).toBeNull();
    await delegate(app, cwd, child, "孙子");
    await settle();
    expect((await arrivalsOf(app, parent)).length).toBe(before);
  });

  it("知道 id 就能改别处的会话：不是自己开的也照改", async () => {
    const { app, cwd, parent } = await bench();
    const other = await app.sessions.create({
      workspace_id: (await app.sessions.row(parent))!.workspace_id,
    });

    const answer = await update(app, cwd, other.id, { session_id: parent, name: "别人替我改的" });

    expect(answer.name).toBe("别人替我改的");
    expect((await app.sessions.row(parent))?.name).toBe("别人替我改的");
  });

  it("被拒的四种：什么都没给、父会话是自己、没有那个会话、目标已在它下面（成环）", async () => {
    const { app, cwd, parent } = await bench();
    const child = await delegate(app, cwd, parent, "儿子");
    const grandchild = await delegate(app, cwd, child, "孙子");

    expect(await update(app, cwd, parent, { session_id: child })).toMatchObject({
      found: true,
      rejected: "nothing-to-update",
    });
    expect(await update(app, cwd, parent, { session_id: child, lineage: child })).toMatchObject({
      rejected: "lineage-self",
    });
    expect(
      await update(app, cwd, parent, { session_id: child, lineage: "s-没这个" }),
    ).toMatchObject({
      rejected: "lineage-missing",
    });
    expect(
      await update(app, cwd, parent, { session_id: parent, lineage: grandchild }),
    ).toMatchObject({ rejected: "lineage-cycle" });
    expect((await app.sessions.row(child))?.lineage).toBe(parent);
  });

  it("没有那个会话：found 为 false，不动任何东西", async () => {
    const { app, cwd, parent } = await bench();

    expect(
      await update(app, cwd, parent, { session_id: "s-没这个", name: "改不了" }),
    ).toMatchObject({ found: false });
  });
});
