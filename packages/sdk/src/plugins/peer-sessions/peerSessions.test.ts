/**
 * 对等会话的投递那一格：**投递照旧，回音不会自己回来**，而「它说了什么」仍然看得到。
 *
 * 断的是双向，两边都要钉住 —— 只断「不会自动回来」的话，删掉一次投递与删掉一条能力在这里分不开：
 *
 * - **不会自己回来**：下级会话答完之后，上级的排队区里一条都没有、历史里也没有那句话，上级没有
 *   因此多跑一轮。一句话的出处是 `prd/06-peer.md`：「平级会话之间通信靠投递消息，禁止等待。发出去
 *   就完了，要结果就靠对方也投一条回来」；`prd/04-session.md`：「谁想要答案自己看；想要对方回话，
 *   等对方自己回」；`TRD.md`：「血缘只用于展示」。血缘（`lineage`）是展示，不是路由表。
 * - **仍然看得到**：上级用 `read_session_status` 看一次，就能看到它答了什么（`lastMessage`）。
 *   这一把工具与那份摘要一直都在 —— 删掉的是宿主替它回话的那一次投递，不是这条能力。
 *
 * 台面是真的 `App`（真的 `Sessions`、真的两个执行体、真的投递与装配），只有模型是一台进程内的
 * 替身：它把收到的每一趟请求记一笔、每趟只回一句话。于是「上级有没有被多叫一轮」这一格是数得
 * 出来的（`replying.calls`），不靠猜。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../models/registry.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import { pathsUnder, tempDir, testSeed, toolContext, until } from "../../../test/bed.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
} from "../../session/peers/names.js";
import { createPeerSessionTools } from "./peerSessionTools.js";

/** 替身回的那一句：一条会话答几轮，库里就有几条一模一样的（这几条用例只看「谁说了」） */
const REPLY = "下级把活干完了";

/** 用例这一侧拿捏那台替身的手柄（模型由 `resolveModel` 按族名现造，用例手里没有它的引用） */
const replying = {
  /** 几趟请求进来过 —— 「上级有没有被多叫一轮」这一格数的就是它 */
  calls: 0,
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
  defaultModel: "replying",
};

/** 这一份用例起过的那几台：`afterEach` 逐个收会话、删临时目录 */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  replying.calls = 0;
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

/** 一份台面：临时数据根（含一条定义）+ 真装配起来的根 + 一段已经醒着的上级会话 */
async function bench(): Promise<{
  readonly app: App;
  readonly cwd: string;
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
        subagents: { allow: [] },
      },
    }),
    "utf-8",
  );

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => REPLY_CONFIG, write: async () => {} },
    paths,
    seed: testSeed(),
    log: { warn: () => undefined, error: () => undefined },
  });
  await app.config.reload();
  await app.definitions.load();
  opened.push({ root, app });

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  // 名字自己起：自动起名会在这一批跑完之后另发一次请求，把「第几趟」搅乱
  app.sessions.patch(row.id, { name: "上级会话", nameSource: "user" });
  await app.sessions.wake(row.id);
  return { app, cwd, parent: row.id };
}

/** 这一段此刻在库里的那几行（按序） */
function rowsOf(app: App, sessionId: string): MessageRow[] {
  return app.store.messages.listBySession(sessionId);
}

/** 这一段自己答过几句（替身每趟只吐那一句，所以数的是「答过几轮」） */
function answersOf(app: App, sessionId: string): MessageRow[] {
  return rowsOf(app, sessionId).filter(
    (message) => message.role === "assistant" && message.content === REPLY,
  );
}

/** 「那一句落地之后，再等一段」：删掉的那次投递若还在，这段时间里它一定已经投到并跑完一轮了 */
async function settle(): Promise<void> {
  await new Promise((done) => setTimeout(done, 200));
}

/** 上级用 `create_session` 派活，带着 `label`；交回下级那一段的 id */
async function delegate(app: App, cwd: string, parent: string): Promise<string> {
  const tool = createPeerSessionTools(app.sessions).find((one) => one.name === CREATE_SESSION_TOOL);
  if (tool === undefined) throw new Error("`create_session` 没有造出来");
  const created = await tool.call(
    { prompt: "把那件活干了", label: "干活的" },
    toolContext({ cwd, sessionId: parent }),
  );
  const answer = JSON.parse(String(created)) as { sessionId?: string; rejected?: string };
  if (answer.sessionId === undefined) throw new Error(`下级没开出来：${String(created)}`);
  return answer.sessionId;
}

describe("对等会话：投递照旧，回音不会自己回来", () => {
  it("下级答完之后上级什么都没收到：那一句不自己回来，投一句话过去照旧送到", async () => {
    const { app, cwd, parent } = await bench();

    // ① 派活：`create_session` 建一段下级会话，并把那句 prompt 投进去
    const child = await delegate(app, cwd, parent);
    await until(() => answersOf(app, child).length === 1, "下级答完第一句");
    replying.calls = 0;

    // ② 回音不会自己回来：那句回答没有被投给开它的那段会话
    await settle();
    expect(replying.calls).toBe(0);
    expect(app.store.inbox.listBySession(parent)).toEqual([]);
    expect(rowsOf(app, parent)).toEqual([]);

    // ③ 投递照旧：上级再投一句话过去，它照旧收下、照旧会去干（`post_message` 这一格没动）
    const post = createPeerSessionTools(app.sessions).find((one) => one.name === POST_MESSAGE_TOOL);
    if (post === undefined) throw new Error("`post_message` 没有造出来");
    const sent = await post.call(
      { sessionId: child, content: "再补一句：换个说法" },
      toolContext({ cwd, sessionId: parent }),
    );
    expect(JSON.parse(String(sent))).toMatchObject({ accepted: true });
    await until(() => answersOf(app, child).length === 2, "下级答完投给它的第二句");

    // ④ 第二句答完之后，上级仍然什么都没收到（回执里也没有「会回来」那一格可说）
    replying.calls = 0;
    await settle();
    expect(replying.calls).toBe(0);
    expect(app.store.inbox.listBySession(parent)).toEqual([]);
    expect(rowsOf(app, parent)).toEqual([]);
  });

  it("上级用 `read_session_status` 一眼就看得见它答了什么", async () => {
    const { app, cwd, parent } = await bench();

    const child = await delegate(app, cwd, parent);
    await until(() => answersOf(app, child).length === 1, "下级答完第一句");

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
    // 这一问是观测，不是等待：问完它不会因此多跑一轮，上级也没有因此被叫醒
    expect(answersOf(app, child).length).toBe(1);
    expect(rowsOf(app, parent)).toEqual([]);
  });
});
