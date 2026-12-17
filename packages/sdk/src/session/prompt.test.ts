/**
 * 头部那几条提示词：它们是这一段历史开头的几格，不是「那份定义文件此刻的内容」。
 *
 * 仓主 2026-12-17 的判词是这三条用例的判据来源：**必须严格以历史为准，不得篡改任何已发出去的历史**
 * —— 篡改历史就是破掉前缀缓存、让用户为同一段上下文重复付钱。三条对着：
 *
 * 1. 同一段会话：改定义（走真的写口 `config.agents.update`：写盘 ＋ 重装）前后，头部与整段历史
 *    **逐字节不变**，连给模型的那一份请求体开头也一样；
 * 2. 重启宿主之后（换一个 `App`、库还是那一个 sqlite 文件，而且盘上那份定义已经改成新的一句）：头部与
 *    重启前逐字节相同 —— 它从库里装回来，不从定义文件现读；
 * 3. 新开的会话拿到的是新定义。
 *
 * 台面是真的 `App`，只有模型是一台进程内的替身（它把收到的每一趟请求体记下来）。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type AppDeps, type Paths } from "../app/App.js";
import { definitionHandlers } from "../definition/procedures.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { SqliteStore } from "../store/SqliteStore.js";
import type { MessageRow } from "../store/Store.js";
import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../test/bed.js";
import { PROMPT_SOURCE_LABEL } from "./prompt.js";

/** 假模型回的那一句 */
const REPLY = "假答复";
/** 定义里那一句提示词：两版各一句，比的就是它在不在、换没换 */
const PROMPT_V1 = "You are the prompt-history testbed assistant, version one.";
const PROMPT_V2 = "You are the prompt-history testbed assistant, version two.";

/** 用例这一侧拿捏那台替身的手柄：每一趟请求体的那几条（角色 + 正文） */
const fixture = { requests: [] as { role: string; content: string }[][] };

/** 一条消息的正文收成一个串（这一步的正文都是纯文本） */
function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

/** 一台进程内的模型：把每一趟请求记下来，回一句正文 */
class EchoModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "prompt-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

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
    yield { content: REPLY };
  }

  // `run` 整段覆盖了，下面几格永远不会被调到 —— 交回一句说清的话，而不是空实现
  protected formatBody(): unknown {
    throw new Error("EchoModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("EchoModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("EchoModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

/** 用例登记的那一族（`models[].family` 指到这里） */
const PROMPT_FAMILY = "test-prompt-history";
MODEL_FAMILIES[PROMPT_FAMILY] = EchoModel;

/** 一份配置：一条端点 + 一条模型 + 全局默认，三级都指着上面那台替身 */
const PROMPT_CONFIG = {
  version: 2,
  endpoints: [{ id: "prompt-endpoint", baseUrl: "http://127.0.0.1:1/v1", apiKey: "prompt-test" }],
  models: [
    {
      id: "prompt-model",
      endpointId: "prompt-endpoint",
      modelName: "prompt-model",
      family: PROMPT_FAMILY,
    },
  ],
};

/** 这一份用例起过的那几台与那几份目录：`afterEach` 逐个收 */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  fixture.requests = [];
  for (const one of opened.splice(0)) {
    await one.app.stop().catch(() => undefined);
    await rm(one.root, { recursive: true, force: true });
  }
});

/** 一条定义文档：只有一句系统提示词（要改的就是这一句） */
function definitionOf(prompt: string): Record<string, unknown> {
  return {
    version: 2,
    id: "default",
    name: "Prompt history testbed",
    messages: [{ role: "system", content: prompt }],
    permissions: {
      tools: { allow: ["*"] },
      skills: { allow: [] },
      mcps: { allow: [] },
      subagents: { allow: [] },
    },
  };
}

interface Bench {
  readonly app: App;
  readonly paths: Paths;
  /** 把盘上那份定义改成这一句提示词（不重读、不重装：那两件事由被测的路去做） */
  readonly writeDefinition: (prompt: string) => Promise<void>;
  /** 建一段人开的会话（`lineage === null`），交回它的 id */
  readonly newSession: () => string;
}

/**
 * 一份台面：临时数据根 + 一条定义。`database` 选库那一份 —— `memory` 是快的那一份（用例 ①③），
 * `sqlite` 那一份真的落盘（用例 ② 要换一个 `App` 读同一个文件）。
 */
async function bench(database: "memory" | "sqlite" = "memory"): Promise<Bench> {
  const root = await tempDir("agents-prompt-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify(definitionOf(PROMPT_V1)),
    "utf-8",
  );

  const app = mount(paths, database);
  // 用例 ② 要换一个 `App` 读同一个库：那一份的目录与库都在这一份里，收尾也由这一份管
  opened.push({ root, app });
  await boot(app);
  return {
    app,
    paths,
    writeDefinition: async (prompt) => {
      await writeFile(
        join(paths.agentsDir, "default.json"),
        JSON.stringify(definitionOf(prompt)),
        "utf-8",
      );
    },
    newSession: () => {
      const workspace = app.workspaces.ensure(cwd);
      const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
      // 名字自己起：自动起名会在这一批跑完之后另发一次请求，把「第几趟」搅乱
      app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
      return row.id;
    },
  };
}

/** 一份根（不加载）：`App` 一个字节都还没读 */
function mount(paths: Paths, database: "memory" | "sqlite"): App {
  const deps: AppDeps = {
    store: database === "sqlite" ? new SqliteStore(paths.databaseFile) : new MemoryStore(),
    blobs: new MemoryBlobs(),
    settings: {
      read: async () => JSON.stringify({ defaultModel: "prompt-model" }),
      write: async () => {},
    },
    paths,
    seed: testSeed(),
    log: { warn: () => undefined, error: () => undefined },
  };
  return new App(deps);
}

/** 起一台根：偏好、清单、定义表各读一遍（这一台自己那一份库里的那几样） */
async function boot(app: App): Promise<void> {
  seedCatalog(app, PROMPT_CONFIG);
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();
}

/** 一段会话此刻在库里的那几行（按序） */
function rowsOf(app: App, sessionId: string): MessageRow[] {
  return app.store.sessionMessages.listBySession(sessionId);
}

/** 头部那几条（按来源标签认：`session/prompt.ts` 那一处注的就是「谁认得它们」） */
function headOf(app: App, sessionId: string): MessageRow[] {
  return rowsOf(app, sessionId).filter(
    (message) => message.source?.kind === "system" && message.source.label === PROMPT_SOURCE_LABEL,
  );
}

/** 一条消息的正文（这一步的正文都是纯文本） */
function textOf(message: { readonly content?: AgentNS.MessageContent } | undefined): string {
  return typeof message?.content === "string" ? message.content : "";
}

describe("头部那几条提示词跟着历史走", () => {
  it("① 改定义（写盘 ＋ 重装）前后：头部与整段历史逐字节不变，给模型的请求体也照旧", async () => {
    const { app, newSession } = await bench();
    const sessionId = newSession();
    const live = await app.sessions.wake(sessionId);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "第一句" });
    await ended;

    const before = rowsOf(app, sessionId);
    expect(textOf(headOf(app, sessionId)[0])).toBe(PROMPT_V1);
    expect(fixture.requests[0]?.[0]).toEqual({ role: "system", content: PROMPT_V1 });

    // 改定义走真的那一趟：写盘 ＋ 用着它的那几段重装（`config.agents.update`）
    const updated = await definitionHandlers(app)["config.agents.update"](
      { agentId: "default", change: { messages: [{ role: "system", content: PROMPT_V2 }] } },
      { app },
    );
    expect(JSON.stringify(updated.definition.messages)).toContain(PROMPT_V2);
    // 盘上那一份确实换了（换的只是文件，不是这一段的记忆）
    expect(JSON.stringify(app.definitions.document("default")?.messages)).toContain(PROMPT_V2);

    // 库里那一段历史逐字节没变：同一个 id、同一个时刻、同一段正文，一条不多一条不少
    expect(JSON.stringify(rowsOf(app, sessionId))).toBe(JSON.stringify(before));
    expect(textOf(headOf(app, sessionId)[0])).toBe(PROMPT_V1);

    // 重装之后活着的那一段（换了执行体，记忆照库装回来）头部仍然是那一句
    const reloaded = await app.sessions.wake(sessionId);
    expect(reloaded).not.toBe(live);
    expect(reloaded.agent.messages.map((message) => plain(message.content))).toEqual([
      PROMPT_V1,
      ...before.slice(1).map((message) => plain(message.content)),
    ]);
    expect(reloaded.agent.messages.map((message) => message.id)).toEqual(
      before.map((message) => message.id),
    );

    // 再问一句：给模型的那一份请求体开头还是老那一句（头部没被偷换成新提示词）
    const next = new Promise<void>((done) => reloaded.onTurnEnded(() => done()));
    reloaded.push({ content: "第二句" });
    await next;
    expect(fixture.requests.at(-1)?.[0]).toEqual({ role: "system", content: PROMPT_V1 });
  }, 30_000);

  it("② 重启宿主之后：头部与重启前逐字节相同（盘上那份定义已经是新的一句）", async () => {
    const { app, paths, newSession } = await bench("sqlite");
    const sessionId = newSession();
    const live = await app.sessions.wake(sessionId);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "重启前那一句" });
    await ended;
    const before = rowsOf(app, sessionId);
    expect(textOf(headOf(app, sessionId)[0])).toBe(PROMPT_V1);

    // 停机，然后把盘上那份定义改成新的一句（重启之后它才是「此刻的定义」）
    await app.stop();
    app.store.close();
    await writeFile(
      join(paths.agentsDir, "default.json"),
      JSON.stringify(definitionOf(PROMPT_V2)),
      "utf-8",
    );

    // 重启：换一个 `App`、库还是那一个文件
    const restarted = mount(paths, "sqlite");
    opened.push({ root: paths.dataRoot, app: restarted });
    await boot(restarted);
    expect(JSON.stringify(restarted.definitions.document("default")?.messages)).toContain(
      PROMPT_V2,
    );

    // 唤醒同一段：头部与重启前逐字节相同 —— 它从库里装回来，不从定义文件现读
    expect(JSON.stringify(rowsOf(restarted, sessionId))).toBe(JSON.stringify(before));
    const again = await restarted.sessions.wake(sessionId);
    expect(again.agent.messages.map((message) => plain(message.content))).toEqual(
      before.map((message) => plain(message.content)),
    );
    expect(again.agent.messages[0]?.id).toBe(before[0]?.id);
    expect(textOf(again.agent.messages[0])).toBe(PROMPT_V1);

    // 而这一次发出去的请求体开头还是老那一句
    fixture.requests = [];
    const next = new Promise<void>((done) => again.onTurnEnded(() => done()));
    again.push({ content: "重启之后那一句" });
    await next;
    expect(fixture.requests[0]?.[0]).toEqual({ role: "system", content: PROMPT_V1 });
  }, 30_000);

  it("③ 新开的会话拿到的是新定义（改完之后建的那一段）", async () => {
    const { app, newSession } = await bench();
    const first = newSession();
    expect(textOf(headOf(app, first)[0])).toBe(PROMPT_V1);

    await definitionHandlers(app)["config.agents.update"](
      { agentId: "default", change: { messages: [{ role: "system", content: PROMPT_V2 }] } },
      { app },
    );
    const second = newSession();
    expect(textOf(headOf(app, second)[0])).toBe(PROMPT_V2);
    // 老的那一段一个字没动
    expect(textOf(headOf(app, first)[0])).toBe(PROMPT_V1);
  }, 30_000);
});
