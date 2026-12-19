/**
 * 对等会话那一格：**子会话答完之后，那一条回答自己回到创建它的那段会话**，而投给别人的会话不会；
 * `read_session_status` 照样看得见「它说了什么」。
 *
 * 两边都要钉住 —— 只钉「会自己回来」的话，把投递写成「投给谁都回来」在这里看不出来：
 *
 * - **会自己回来**：子会话答完一轮（`idle` 那一拍），这一轮那条回答由宿主投给创建它的那段会话
 *   （`Sessions.reportAnswer`）。旧版真跑过：`reference/agents/packages/sdk/src/runtime/AgentRuntime.ts:453`
 *   的 `reportAnswer`，挂同一条事实流上（`:290` 的 `if (fact.type === "idle")`）—— 按
 *   `dev-docs/prd/00-frame.md` 硬规矩 1（「旧版需求只认两件事：代码里真跑，或 `docs/zh/*.md` 明写」）
 *   这是存量行为。一条回答只投一次，判据是那一条回答自己的 id、不是正文：正文一样的第二句照样要投。
 * - **投给别人的会话不会**：`post_message` 投给一段不是我开的会话，它的回答回给它自己的上级；并且
 *   不是子会话（`lineage === null`）的那一段压根没有可投的人。
 * - **仍然看得到**：`read_session_status` 的 `lastMessage` 一直都在（`lastAssistantExcerpt`），这一问
 *   是观测不是等待 —— 问完它不会因此多跑一轮。
 * - **投不出去只有一种**：创建它的那一段不在了。那时不抛，只记一行英文 warn（读它的人不存在，
 *   那是唯一允许丢一条回答的情形）。
 *
 * 台面是真的 `App`（真的 `Sessions`、真的执行体、真的投递与装配），只有模型是一台进程内的替身：
 * 它把收到的每一趟请求记一笔、每趟回一句话（`replying.silent` 一立就一个字都不说 —— 用来造
 * 「这一轮没有文本回答」与「再回到 `idle` 时历史末尾还是那一条已经投过的回答」）。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../../modules/models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../modules/models/registry.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import { pathsUnder, tempDir, testSeed, toolContext, until, seedCatalog } from "../../../test/bed.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
} from "../../modules/session/peers/names.js";
import { createPeerSessionTools } from "./peerSessionTools.js";
import { peerSessions } from "./index.js";

/** 替身回的那一句：一条会话答几轮，库里就有几条一模一样的（这几条用例只看「谁说了」） */
const REPLY = "下级把活干完了";

/** 用例这一侧拿捏那台替身的手柄（模型由 `resolveModel` 按族名现造，用例手里没有它的引用） */
const replying = {
  /** 几趟请求进来过 —— 「上级有没有因为这一句多跑一轮」这一格数的就是它 */
  calls: 0,
  /** 立着的时候一个字都不说：这一轮没有文本回答 */
  silent: false,
};

/** 一台进程内的模型：收到请求就回一句正文 */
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

  // `run` 整段覆盖了，下面几格永远不会被调到 —— 交回一句说清的话，而不是空实现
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

/** 用例登记的那一族（`models[].family` 指到这里） */
const REPLY_FAMILY = "test-replying-peers";
MODEL_FAMILIES[REPLY_FAMILY] = ReplyingModel;

/** 一份配置：一条端点 + 一条模型 + 全局默认，三级都指着上面那台替身 */
const REPLY_CONFIG = {
  version: 2,
  endpoints: [{ id: "replying", baseUrl: "http://127.0.0.1:1/v1", apiKey: "peers-test" }],
  models: [{ id: "replying", endpointId: "replying", modelName: "replying", family: REPLY_FAMILY }],
};

/** 这一份用例起过的那几台：`afterEach` 逐个收会话、删临时目录 */
const opened: { readonly root: string; readonly app: App }[] = [];

/** 这一份用例记下来的进程日志（`app.log.warn`）：「投不出去只记一行」那一格数的就是它 */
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

/**
 * 一份台面：临时数据根（含一条定义）+ 真装配起来的根 + 一段已经醒着的上级会话。
 *
 * `withPeerTools` 立着时把 `peer-sessions` 那一颗插件也装上去：只有装了它，装配才会看到那四把
 * 工具（不装就是「没有这一份能力」，见 `index.ts`）。
 */
async function bench(withPeerTools = false): Promise<{
  readonly app: App;
  readonly cwd: string;
  /** 项目那一行：用例要自己建一段会话时挂给它 */
  readonly workspaceId: string;
  /** 上级那一段：它是人建的（`lineage === null`），下级会话由它开出来 */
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
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
      },
    }),
    "utf-8",
  );

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    // 偏好那几格住在 `settings.json`（`TRD.md` §18.3）：全局默认模型是设置
    settings: { read: async () => JSON.stringify({ defaultModel: "replying" }), write: async () => {} },
    paths,
    seed: testSeed(),
    log: { warn: (line) => warns.push(line), error: () => undefined },
  });
  seedCatalog(app, REPLY_CONFIG);
  if (withPeerTools) app.install(peerSessions);
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();
  opened.push({ root, app });

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  // 名字自己起：自动起名会在这一批跑完之后另发一次请求，把「第几趟」搅乱
  app.sessions.patch(row.id, { name: "上级会话", nameSource: "user" });
  await app.sessions.wake(row.id);
  return { app, cwd, workspaceId: workspace.id, parent: row.id };
}

/** 这一段此刻在库里的那几行（按序） */
function rowsOf(app: App, sessionId: string): MessageRow[] {
  return app.store.sessionMessages.listBySession(sessionId);
}

/** 这一段自己答过几句（替身每趟只吐那一句，所以数的是「答过几轮」） */
function answersOf(app: App, sessionId: string): MessageRow[] {
  return rowsOf(app, sessionId).filter(
    (message) => message.role === "assistant" && message.content === REPLY,
  );
}

/** 别人投进这一段的那几行：回答回话落地的就是这几行，来源标着是谁说的 */
function arrivalsOf(app: App, sessionId: string): MessageRow[] {
  return rowsOf(app, sessionId).filter((message) => message.source?.kind === "agent");
}

/**
 * 这一行是不是「那一段说了什么」那一句：内核在投递时给正文加了一行来源注释（「这条消息来自 X
 * 自动推送」），回答本身原样跟在后面 —— 不截断、不加包装（截断等于替它改口）。
 */
function saysAnswer(row: MessageRow | undefined, label: string): boolean {
  const content = typeof row?.content === "string" ? row.content : "";
  return content.includes(`这条消息来自 ${label}`) && content.endsWith(`\n${REPLY}`);
}

/** 等这一段回到 `idle`（这一批跑完、排队区真空）—— 「这一轮结束了」那个时刻 */
async function idleAgain(app: App, sessionId: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const status = await app.sessions.statusOf(sessionId);
    if (status.found && status.alive && status.status === "idle") return;
    if (Date.now() > deadline) throw new Error(`等了 10s：会话「${sessionId}」还没回到 idle`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** 「那一句落地之后，再等一段」：那条投递若还在路上，这段时间里它一定已经投到并跑完一轮了 */
async function settle(): Promise<void> {
  await new Promise((done) => setTimeout(done, 200));
}

/**
 * 上级用 `create_session` 派活，带着 `label`；交回下级那一段的 id。
 *
 * `label` 得给得出来：多层的用例里两层各有自己的名字，靠它认「这一句是谁说的」。
 */
async function delegate(
  app: App,
  cwd: string,
  parent: string,
  label = "干活的",
): Promise<string> {
  const tool = createPeerSessionTools(app.sessions).find((one) => one.name === CREATE_SESSION_TOOL);
  if (tool === undefined) throw new Error("`create_session` 没有造出来");
  const created = await tool.call(
    { prompt: "把那件活干了", label },
    toolContext({ cwd, sessionId: parent }),
  );
  const answer = JSON.parse(String(created)) as { sessionId?: string; rejected?: string };
  if (answer.sessionId === undefined) throw new Error(`下级没开出来：${String(created)}`);
  return answer.sessionId;
}

/** 从 `from` 给 `to` 投一句话；交回 `post_message` 那一份回执（原样 JSON） */
async function post(
  app: App,
  cwd: string,
  from: string,
  to: string,
  content: string,
): Promise<Record<string, unknown>> {
  const tool = createPeerSessionTools(app.sessions).find((one) => one.name === POST_MESSAGE_TOOL);
  if (tool === undefined) throw new Error("`post_message` 没有造出来");
  const sent = await tool.call({ sessionId: to, content }, toolContext({ cwd, sessionId: from }));
  return JSON.parse(String(sent)) as Record<string, unknown>;
}

describe("下级答完之后，那条回答自己回到创建它的那段会话", () => {
  it("下级答完一轮：那条回答落进上级的历史，同一条回答不再投第二遍，正文一样的第二句照样要投", async () => {
    const { app, cwd, parent } = await bench();

    // ① 派活：`create_session` 建一段下级会话，并把那句 prompt 投进去
    const child = await delegate(app, cwd, parent);
    await until(() => answersOf(app, child).length === 1, "下级答完第一句");

    // ② 那一条回答自己回来：落在上级的历史里，来源标着是谁说的（`{ kind: "agent", label }`）
    await until(() => arrivalsOf(app, parent).length === 1, "上级收到下级那一句回答");
    const arrival = arrivalsOf(app, parent)[0];
    expect(saysAnswer(arrival, "干活的")).toBe(true);
    expect(arrival?.source).toEqual({ kind: "agent", label: "干活的" });
    // 它是排队区里的一句话，不是一条落库就完了的记录：上级因此真的多跑了一轮
    await until(() => answersOf(app, parent).length === 1, "上级答完那一轮");

    // ③ 同一条回答不投第二遍：下级这一轮一个字都没说，回到 `idle` 时历史末尾还是那一条
    replying.silent = true;
    const quiet = await post(app, cwd, parent, child, "再说一句，但不用说话");
    expect(quiet).toMatchObject({ accepted: true, owned: true });
    await idleAgain(app, child);
    await settle();
    expect(arrivalsOf(app, parent)).toHaveLength(1);
    expect(warns).toEqual([]);

    // ④ 判据是那一条回答自己的 id、不是正文：下级再答一句一模一样的正文，照样要投给上级
    replying.silent = false;
    const again = await post(app, cwd, parent, child, "再答一句");
    expect(again).toMatchObject({ accepted: true, owned: true });
    await until(() => answersOf(app, child).length === 2, "下级答完第二句");
    await until(() => arrivalsOf(app, parent).length === 2, "上级收到第二句");
    expect(saysAnswer(arrivalsOf(app, parent)[1], "干活的")).toBe(true);
  });

  it("上级用 `read_session_status` 照样看得见它答了什么（这一问只是观测，不是等）", async () => {
    const { app, cwd, parent } = await bench();

    const child = await delegate(app, cwd, parent);
    await until(() => answersOf(app, child).length === 1, "下级答完第一句");
    await until(() => arrivalsOf(app, parent).length === 1, "上级收到下级那一句回答");

    const status = createPeerSessionTools(app.sessions).find(
      (one) => one.name === READ_SESSION_STATUS_TOOL,
    );
    if (status === undefined) throw new Error("`read_session_status` 没有造出来");
    const answer = JSON.parse(
      String(await status.call({ sessionId: child }, toolContext({ cwd, sessionId: parent }))),
    ) as { found: boolean; label: string; lastMessage: string | null };

    expect(answer.found).toBe(true);
    expect(answer.label).toBe("干活的");
    // 它答了什么：这一格就是「谁想要答案自己看」那一句里的「看」
    expect(answer.lastMessage).toBe(REPLY);
    // 这一问是观测，不是等待：问完它不会因此多跑一轮，上级也没有因此再收到一句
    await settle();
    expect(answersOf(app, child).length).toBe(1);
    expect(arrivalsOf(app, parent)).toHaveLength(1);
  });

  it("不是子会话（`lineage === null`）不往上投：投给这样一段，回音不会回来", async () => {
    const { app, cwd, workspaceId, parent } = await bench();

    // 另一段用户建的会话（`lineage === null`）：它的收件人是人，也就是屏幕，没有一个上级可投
    const other = app.sessions.create({ workspaceId, agentId: "default" });
    app.sessions.patch(other.id, { name: "另一段会话", nameSource: "user" });
    await app.sessions.wake(other.id);

    // 上级投一句话过去，它答了一句
    const sent = await post(app, cwd, parent, other.id, "说句话");
    expect(sent).toMatchObject({ accepted: true, owned: false });
    await until(() => answersOf(app, other.id).length === 1, "那一段答完一句");
    await settle();

    // 它答的那一句没有被投给任何一段：上级的历史与排队区里都没有它
    expect(arrivalsOf(app, parent)).toEqual([]);
    expect(app.store.sessionInbox.listBySession(parent)).toEqual([]);
    // 也没有谁来报「投不出去」：它不是子会话，压根没有第二个人可投
    expect(warns).toEqual([]);
  });

  it("这一轮没有文本回答（只调了工具）不投，也不记日志", async () => {
    const { app, cwd, parent } = await bench();

    // 替身一个字都不说：历史里没有一条取得出正文的 assistant 消息（与「只调了工具、没说话」
    // 走的是同一个判据 —— `lastAssistantAnswer` 交 `null`）
    replying.silent = true;
    const child = await delegate(app, cwd, parent);
    await idleAgain(app, child);
    await settle();

    expect(arrivalsOf(app, parent)).toEqual([]);
    expect(warns).toEqual([]);
  });

  it("上级不在：不抛，只记一行英文 warn", async () => {
    const { app, cwd, parent } = await bench();

    const child = await delegate(app, cwd, parent);
    await until(() => answersOf(app, child).length === 1, "下级答完第一句");
    // 上级被删掉：它的行不在了，也没有活物
    await app.sessions.delete(parent);

    // 下级再说一句 —— 这一轮答完要投给一个不存在的上级
    const live = await app.sessions.wake(child);
    live.push({ content: "上级已经不在了，这一句还答不答" });
    await until(() => answersOf(app, child).length === 2, "下级又答了一句");

    // 投不出去只有一种：读它的人不存在。那是唯一允许丢一条回答的情形，所以只记一行、不抛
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

  it("`post_message` 的回执说清那一段是不是我开的：两支的回音不一样", async () => {
    const { app, cwd, workspaceId, parent } = await bench();

    // 我开的那一段：`owned: true`，回执说「它答完之后那条回答会投回我这里」
    const child = await delegate(app, cwd, parent);
    await until(() => arrivalsOf(app, parent).length === 1, "上级收到下级那一句回答");
    const mine = await post(app, cwd, parent, child, "再补一句：换个说法");
    expect(mine).toMatchObject({ accepted: true, owned: true });
    expect(String(mine.hint)).toContain("its answer comes back to me on its own");

    // 别人开的那一段：`owned: false`，它的回答回给开它的那段，不长我这里
    const owner = app.sessions.create({ workspaceId, agentId: "default" });
    app.sessions.patch(owner.id, { name: "开它的那段", nameSource: "user" });
    await app.sessions.wake(owner.id);
    const sibling = app.sessions.create({ workspaceId, agentId: "default", lineage: owner.id });
    app.sessions.patch(sibling.id, { name: "别人开的", nameSource: "user" });
    await app.sessions.wake(sibling.id);

    const theirs = await post(app, cwd, parent, sibling.id, "说句话");
    expect(theirs).toMatchObject({ accepted: true, owned: false });
    expect(String(theirs.hint)).toContain("nothing comes back to me on its own");

    // 它答的那一句落在开它的那段（`owner`）身上；上级这边收到的都是自己那一段孩子投回来的
    await until(() => arrivalsOf(app, owner.id).length === 1, "开它的那段收到它那一句");
    await settle();
    expect(saysAnswer(arrivalsOf(app, owner.id)[0], "别人开的")).toBe(true);
    expect(arrivalsOf(app, parent).filter((row) => saysAnswer(row, "别人开的"))).toEqual([]);
    expect(arrivalsOf(app, parent).every((row) => saysAnswer(row, "干活的"))).toBe(true);
  });
});

/**
 * 2026-12-19 仓主裁定：**子会话也能开子会话**（不再「只限一层」）。
 *
 * 两条要钉住：① 装配不按形态摘 `create_session` —— 子会话手上那一把与人类建的会话手上的是同一把；
 * ② 回音仍然按血缘找**直接上级**（孙会话那一句回到开它的子会话，不是一路投到最上面那段）。
 */
describe("不限层：子会话也能开子会话", () => {
  it("子会话形态的装配清单里照样有 `create_session`，与人类建的那一段逐名相同", async () => {
    const { app, cwd } = await bench(true);
    const row = app.workspaces.ensure(cwd);
    const workspace = await app.workspaces.open(row.id);
    const permissions = { tools: { allow: ["*"] }, skills: { allow: [] }, mcps: { allow: [] } };
    const model = { input: ["text"] as ("text" | "image" | "file")[], tools: true };

    const child = workspace.assembly({ model, permissions, shape: "child" });
    const human = workspace.assembly({ model, permissions, shape: "human" });

    const names = child.tools.map((tool) => tool.name);
    expect(names).toContain(CREATE_SESSION_TOOL);
    // 两支逐名相同：`child` 这一支今天一条都不摘（`EXCLUDED.child` 是空的）
    expect(names).toEqual(human.tools.map((tool) => tool.name));
    expect(child.report.filter((one) => one.why === "excluded")).toEqual([]);
  });

  it("四代同堂：每一层的血缘指着开它的那一段，最深那一句回答只回到它的直接上级", async () => {
    const { app, cwd, parent } = await bench();

    // ① 根 → 子：子会话答完一轮，那一句回给根
    const child = await delegate(app, cwd, parent, "子会话");
    await until(() => answersOf(app, child).length === 1, "子会话答完第一句");
    await until(() => arrivalsOf(app, parent).some((row) => saysAnswer(row, "子会话")), "根收到子会话那一句");

    // ② 子 → 孙：子会话手上也有 `create_session`（同一个工具，不看血缘）
    const grandchild = await delegate(app, cwd, child, "孙会话");
    // ③ 孙 → 曾孙：再往下一层照样开得出来 —— 不设上限
    const great = await delegate(app, cwd, grandchild, "曾孙");

    expect((await app.sessions.viewOf(child)).lineage).toBe(parent);
    expect((await app.sessions.viewOf(grandchild)).lineage).toBe(child);
    expect((await app.sessions.viewOf(great)).lineage).toBe(grandchild);

    // ④ 曾孙那一句回答落在它的直接上级（孙会话）名下
    await until(
      () => arrivalsOf(app, grandchild).some((row) => saysAnswer(row, "曾孙")),
      "孙会话收到曾孙那一句",
    );
    // ⑤ 不是一路投到最上面：根与子会话都收不到「曾孙」那一句（它们只收到自己那一段孩子的）
    expect(arrivalsOf(app, parent).filter((row) => saysAnswer(row, "曾孙"))).toEqual([]);
    expect(arrivalsOf(app, child).filter((row) => saysAnswer(row, "曾孙"))).toEqual([]);
    expect(warns).toEqual([]);
  });
});
