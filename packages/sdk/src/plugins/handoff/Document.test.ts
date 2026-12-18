/**
 * 自交接那一趟（`mode: "self"`）的一条真回合：真 `App`、真会话、真装配、真的 `write` 工具，只有模型是
 * 进程内的替身（它按指令把那把工具点一次）。
 *
 * 为什么要有这一份：`Document.ts` 的 `writeBySelf` 是唯一一处「往这一段的队列里投一条指令、等这一回合
 * 落定、再等这一批收口」（`waitOutcome` / `waitRoundOver` 那两句）的路。它此前没有任何用例 —— 交接那
 * 一颗只有 `Ask.test.ts` 一份，而那一份判的是「问不问、起几趟」，一趟都没真跑到写文档那一步。
 *
 * 判的就是那三件事，按人看得见的顺序：
 *
 * 1. **盘上有那一份**：模型点的 `write` 真的落在指令给的那条路上（路径是指令带进去的，模型自己认）；
 * 2. **历史一条都不多**：交接那一回合（指令、工具调用、回执）跑完之后整段撤回 —— 这是这一档「不动
 *    历史」那条口径的判据；
 * 3. **交接态放开**：`handingOff` 收场回到 `false`（界面上那一格按它算）。
 */
import { readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { pathsUnder, seedCatalog, tempDir, testSeed, until } from "../../../test/bed.js";
import { App } from "../../app/App.js";
import type { AppDeps, Paths } from "../../app/App.js";
import type { EndpointModelOptions } from "../../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../models/registry.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { builtinTools } from "../builtin-tools/index.js";
import { HANDOFF_DOCUMENT_NOTICE_CODE, startDocument } from "./Document.js";
import { handoff } from "./index.js";

/** 一条消息的正文收成一个串（这一趟的正文都是纯文本） */
function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

/** 指令里那一条参数：本次交接文档的绝对路径（`Document.ts` 的 `createHandoffInstruction` 拼的） */
const PATH_LINE = /^- Handoff document absolute path: (.+)$/m;

/** 那一份文档的正文：够长就行，判据是「盘上那一份与这一份逐字相等」 */
const BODY = "# Handoff Document\n\n## 🎬 交接点\n\n这一趟把自交接这一条路走完。\n";

/** 这一份用例点过多少次 `write`：一趟只点一次，点完那一次之后回一句确认 */
let writes = 0;

/**
 * 一台进程内的模型：第一次被问就把 `write` 点到指令给的那条路上，之后再问只回一句确认。
 *
 * 路径不从用例里算（文件名带时间戳，算不出第二次）：**从指令里读** —— 真实那一台模型也是这么做的。
 */
class HandoffModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "handoff-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    const instruction = request.messages.map((message) => plain(message.content)).join("\n");
    const path = PATH_LINE.exec(instruction)?.[1]?.trim();
    if (writes === 0 && path !== undefined) {
      writes += 1;
      yield {
        tool_calls: [
          {
            index: 0,
            id: "call-handoff",
            type: "function",
            function: { name: "write", arguments: JSON.stringify({ path, content: BODY }) },
          },
        ],
      };
      return;
    }
    yield { content: "The handoff document is written." };
  }

  // `run` 整段覆盖了，下面这几格永远不会被调到 —— 交回一句说清的话，而不是空实现
  protected formatBody(): unknown {
    throw new Error("HandoffModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("HandoffModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("HandoffModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

/** 用例登记的那一族（`models[].family` 指到这里） */
const HANDOFF_FAMILY = "test-handoff-self";
MODEL_FAMILIES[HANDOFF_FAMILY] = HandoffModel;

/** 一条端点 ＋ 一条模型：都不出网（`run` 整段覆盖了），`baseUrl` 只是必填的那一格 */
const CATALOG = {
  version: 2,
  endpoints: [{ id: "handoff-endpoint", baseUrl: "http://127.0.0.1:1/v1", apiKey: "handoff-test" }],
  models: [
    {
      id: "handoff-model",
      endpointId: "handoff-endpoint",
      modelName: "handoff-model",
      family: HANDOFF_FAMILY,
    },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  writes = 0;
  for (const one of opened.splice(0)) {
    await one.app.stop().catch(() => undefined);
    await rm(one.root, { recursive: true, force: true });
  }
});

/**
 * 一份台面：临时数据根 ＋ 盘上一条定义 ＋ 一段会话行（都照产品那几颗装）。
 *
 * 只装这两颗：`builtinTools`（那一趟要的 `write` 在它里面）与 `handoff`（交接门与 `app.handoff`）。
 * 不装别的模块：这一趟判的是自交接写完文档那一条路，别的模块一根手指都不碰它。
 */
async function testbed(): Promise<{
  readonly app: App;
  readonly sessionId: string;
  readonly cwd: string;
  readonly paths: Paths;
}> {
  const root = await tempDir("agents-handoff-document-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Handoff document testbed",
      messages: [{ role: "system", content: "You are the handoff document testbed assistant." }],
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
        subagents: { allow: [] },
      },
    }),
    "utf-8",
  );

  const deps: AppDeps = {
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    settings: {
      read: async () => JSON.stringify({ defaultModel: "handoff-model" }),
      write: async () => {},
    },
    paths,
    seed: testSeed(),
    log: { warn: () => undefined, error: () => undefined },
  };
  const app = new App(deps);
  for (const plugin of [builtinTools, handoff]) app.install(plugin);
  seedCatalog(app, CATALOG);
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  opened.push({ root, app });
  return { app, sessionId: row.id, cwd, paths };
}

describe("自交接那一趟（mode: self，只写文档）", () => {
  it("模型把文档写到指令给的那条路上：盘上有一份、历史一条都不多、交接态放开", async () => {
    const { app, sessionId, cwd } = await testbed();
    // 这一趟要求这一段是活的（`assertStartable`）：叫醒它，队列空着，一个请求都不发
    await app.sessions.wake(sessionId);
    const before = app.store.sessionMessages.listBySession(sessionId).length;

    await startDocument(app, { sessionId, mode: "self", kind: "document", minHandoffBytes: 1 });
    // 开场那一帧先挂上：`handingOff` 在起趟那一刻是 `true`
    await until(() => app.sessions.isHandingOff(sessionId), "这一段进交接态");
    // 结局从通知里看（`startDocument` 不等那一趟的结果）
    await until(
      () => app.notices.list(sessionId).some((one) => one.code === HANDOFF_DOCUMENT_NOTICE_CODE),
      "这一趟的结局落到通知上",
      30_000,
    );

    // ① 盘上有那一份，正文逐字相等 —— 模型点的那次 `write` 落的是指令给的那条路
    const dir = join(cwd, ".ai-zen", "handoffs");
    const written = (await readdir(dir)).filter((name) => name.endsWith(".md"));
    expect(written).toHaveLength(1);
    expect(await readFile(join(dir, written[0] ?? ""), "utf-8")).toBe(BODY);

    // ② 历史一条都不多：交接那一回合（指令、工具调用、回执）整段撤回了
    expect(app.store.sessionMessages.listBySession(sessionId)).toHaveLength(before);

    // ③ 交接态放开
    expect(app.sessions.isHandingOff(sessionId)).toBe(false);
  }, 45_000);
});
