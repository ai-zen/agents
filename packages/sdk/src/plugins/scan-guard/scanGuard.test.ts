/**
 * 扫盘闸这一颗在**真装配**里的样子：装上它之后，模型那条 `exec` 命令撞上判据时，内核交回的那句
 * 拒绝话术就是那条 tool 消息的正文 —— 模型读得到，自行改对。
 *
 * 两条判据各自那一侧的判决在 `verdict.test.ts` 里逐条钉过（那个纯函数不读盘、不问根）；这一份判的是
 * 「装上去之后真的拦、拦下之后那条消息里是什么」，所以台面是真的：真 `App`、真装配、真模型替身，
 * 只把两台工具的 `call` 换成记账（没有一条命令真的跑出去 —— 拦不拦得住是这一份要看的事，
 * 跑不跑是另一回事）。
 *
 * 三件事各一条用例：
 *
 * 1. 拦得下：模型的 `exec {command: "find / -name foo"}` 之后，历史里那条 tool 消息的正文就是那句
 *    拒绝（`Blocked: … whole-disk scan …`），而工具一次都没被调到，那一批照样跑完；
 * 2. 放得行：`grep -r --exclude-dir=node_modules x .` 走到工具那儿（`call` 被调到一次），历史里那条
 *    tool 消息的正文是工具自己回的那一句；带 `ALLOW_NODE_MODULES` 那一条同理；
 * 3. 只占一个口：装这一颗之后它不 `provide`、不登记来源、不注册路由（`app.modules.names()` 里没有它）。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration, Tool } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../../test/bed.js";
import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../../modules/models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../modules/models/registry.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import { scanGuard } from "./index.js";

/** 假模型那一条答复：这一批跑完不再叫工具 */
const REPLY = "假答复";

/** 一条消息的正文收成一个串（这一份的正文都是纯文本） */
function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

/** 用例这一侧拿捏那台替身的手柄 */
const fixture = {
  /** 下一趟要交回的那一次工具调用；交完就清掉 */
  call: undefined as { name: string; args: Record<string, unknown> } | undefined,
};

/** 一台进程内的模型：按手柄交回一次工具调用，其余时候回一句正文 */
class CallModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "scan-guard-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(request: ChatRequest, init?: { signal?: AbortSignal; onopen?: () => void }) {
    init?.onopen?.();
    // 起名那一趟不带工具（`session/title.ts` 的 `draft`）：交一句能当名字的话就够，不叫工具
    if (!request.tools.some((tool) => tool.function.name === "exec")) {
      yield { content: "no tools here" };
      return;
    }
    const call = fixture.call;
    if (call !== undefined) {
      fixture.call = undefined;
      yield {
        tool_calls: [
          {
            index: 0,
            id: `call-${Math.random().toString(36).slice(2)}`,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          },
        ],
      };
      return;
    }
    yield { content: REPLY };
  }

  // `run` 整段覆盖了，下面三格永远不会被调到 —— 交回一句说清的话，而不是空实现
  protected formatBody(): unknown {
    throw new Error("CallModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("CallModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("CallModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

/** 用例登记的那一族（`models[].family` 指到这里） */
const CALL_FAMILY = "test-scan-guard";
MODEL_FAMILIES[CALL_FAMILY] = CallModel;

/** 一份配置：一条端点 + 一条模型（三级都指着上面那台替身） */
const CALL_CONFIG = {
  version: 2,
  endpoints: [{ id: "scan-endpoint", baseUrl: "http://127.0.0.1:1/v1", apiKey: "scan-test" }],
  models: [
    { id: "scan-model", endpointId: "scan-endpoint", modelName: "scan-model", family: CALL_FAMILY },
  ],
};

/** 这一份用例起过的台面：`afterEach` 逐个收会话、删临时目录 */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  fixture.call = undefined;
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

/** 那把小工具替了身：`exec` 的名字与参数表都在（模型看得见它），`call` 只记账、什么命令都不跑 */
interface Recorder {
  readonly calls: unknown[];
}

/** 装一把记名的 `exec`：它出现在模型手上的工具清单里，而 `call` 只把参数记下来 */
function fakeExec(recorder: Recorder): Tool {
  return {
    name: "exec",
    description: "Run a shell command (test stand-in: it records the call and runs nothing).",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeout: { type: "number" },
      },
      required: ["command", "timeout"],
      additionalProperties: false,
    },
    call: async (input: unknown): Promise<string> => {
      recorder.calls.push(input);
      return "ran";
    },
  };
}

/** 一份台面：临时数据根 + 真 `App` + 一条定义 + 装好的 `scanGuard` + 那把记名的 `exec` */
async function testbed(): Promise<{
  readonly app: App;
  readonly cwd: string;
  readonly recorder: Recorder;
  readonly sessionId: string;
}> {
  const root = await tempDir("agents-scan-guard-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Scan guard testbed",
      messages: [{ role: "system", content: "You are the scan-guard testbed assistant." }],
      permissions: { tools: { allow: ["*"] }, skills: { allow: [] }, mcps: { allow: [] } },
    }),
    "utf-8",
  );

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    settings: {
      read: async () => JSON.stringify({ defaultModel: "scan-model" }),
      write: async () => {},
    },
    log: { warn: () => undefined, error: () => undefined },
    paths,
    seed: testSeed(),
  });
  seedCatalog(app, CALL_CONFIG);
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();

  const recorder: Recorder = { calls: [] };
  app.sources.register({
    id: "scan-guard-test-exec",
    async discover(): Promise<void> {},
    candidates: () => [{ name: "exec", dimension: "tools" as const, tool: fakeExec(recorder) }],
    instantiate: ({ names }) => (names.includes("exec") ? [fakeExec(recorder)] : []),
  });
  // 这一颗就是被测的那一颗（宿主那一侧的装法是 `PRODUCT_PLUGINS` 里那一行）
  app.install(scanGuard);
  opened.push({ root, app });

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
  return { app, cwd, recorder, sessionId: row.id };
}

/** 这一段会话此刻那些 tool 消息的正文（拒的那一句与工具自己回的那一句都落在这里） */
function toolTextsOf(app: App, sessionId: string): string[] {
  return app.store.sessionMessages
    .listBySession(sessionId)
    .filter((row: MessageRow) => row.role === "tool")
    .map((row) => plain(row.content));
}

/** 叫一次 `exec` 并等这一批跑完（叫工具 → 结果回到模型 → 模型答完） */
async function runExec(app: App, sessionId: string, command: string): Promise<void> {
  const live = await app.sessions.wake(sessionId);
  fixture.call = { name: "exec", args: { command, timeout: 1000 } };
  const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
  live.push({ content: "跑一句" });
  await ended;
}

describe("装上之后：拒绝那一句就是那条 tool 消息的正文", () => {
  it("扫全盘 → 拒，工具一次都没被调到，模型读到的是那句 `whole-disk scan`", async () => {
    const { app, sessionId, recorder } = await testbed();
    await runExec(app, sessionId, "find / -name foo");

    // 这一条命令没有跑出去：那把工具的 `call` 一次都没进
    expect(recorder.calls).toEqual([]);
    // 而模型手上有那一条 tool 消息，正文就是拒的那一句
    const texts = toolTextsOf(app, sessionId);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("whole-disk scan is not allowed");
    expect(texts[0]).toContain('"find / -name foo"');
    // 那一批照样跑完（软拒不是失败）：模型看见那句拒之后又答了一句，历史里那条助手消息在
    const assistantTexts = app.store.sessionMessages
      .listBySession(sessionId)
      .filter((row: MessageRow) => row.role === "assistant")
      .map((row) => plain(row.content));
    expect(assistantTexts).toContain(REPLY);
  }, 30_000);

  it("递归扫描没排除 node_modules → 拒，句子告诉模型怎么改", async () => {
    const { app, sessionId, recorder } = await testbed();
    await runExec(app, sessionId, "grep -r x .");

    expect(recorder.calls).toEqual([]);
    const texts = toolTextsOf(app, sessionId);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("does not exclude node_modules");
    expect(texts[0]).toContain("--exclude-dir=node_modules");
    expect(texts[0]).toContain("ALLOW_NODE_MODULES");
  }, 30_000);

  it("排除写法给了 → 放行：工具真的被调到，那条 tool 消息里是工具自己回的那一句", async () => {
    const { app, sessionId, recorder } = await testbed();
    await runExec(app, sessionId, "grep -r --exclude-dir=node_modules x .");

    expect(recorder.calls).toEqual([
      { command: "grep -r --exclude-dir=node_modules x .", timeout: 1000 },
    ]);
    const texts = toolTextsOf(app, sessionId);
    expect(texts).toEqual(["ran"]);
  }, 30_000);

  it("带着 ALLOW_NODE_MODULES 的递归扫描放行", async () => {
    const { app, sessionId, recorder } = await testbed();
    await runExec(app, sessionId, "ALLOW_NODE_MODULES=1 grep -r x .");

    expect(recorder.calls).toHaveLength(1);
    expect(toolTextsOf(app, sessionId)).toEqual(["ran"]);
  }, 30_000);
});

describe("只占四样口里的「干预」那一列", () => {
  it("不 provide、不登记来源、不注册路由（模块名册里没有它）", async () => {
    const { app } = await testbed();
    expect(app.modules.names()).not.toContain("scan-guard");
    expect(app.modules.names()).toEqual([]);
  });
});
