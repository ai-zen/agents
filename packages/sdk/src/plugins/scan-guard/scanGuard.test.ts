import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration, Tool } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
import { App } from "../../app/App.js";
import type { EndpointModelOptions } from "../../modules/models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../modules/models/registry.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import type { MessageRow } from "../../store/Store.js";
import { ScanGuardPlugin } from "./index.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { DefinitionsPlugin } from "../definitions/index.js";
import { ConfigPlugin } from "../config/index.js";
import { SettingsPlugin } from "../settings/index.js";

const REPLY = "假答复";

function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

const fixture = {
  call: undefined as { name: string; args: Record<string, unknown> } | undefined,
};

class CallModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "scan-guard-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(request: ChatRequest, init?: { signal?: AbortSignal; onopen?: () => void }) {
    init?.onopen?.();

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

const CALL_FAMILY = "test-scan-guard";
MODEL_FAMILIES[CALL_FAMILY] = CallModel;

const CALL_CONFIG = {
  version: 2,
  endpoints: [{ id: "scan-endpoint", baseUrl: "http://127.0.0.1:1/v1", apiKey: "scan-test" }],
  models: [
    { id: "scan-model", endpointId: "scan-endpoint", modelName: "scan-model", family: CALL_FAMILY },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  fixture.call = undefined;
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

interface Recorder {
  readonly calls: unknown[];
}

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
      custom: true,
      permissions: { tools: { allow: ["*"] }, skills: { allow: [] }, mcps: { allow: [] } },
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ defaultModel: "scan-model" }));

  const app = new App({
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    paths,
    seed: testSeed(),
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  seedCatalog(store, CALL_CONFIG);

  const recorder: Recorder = { calls: [] };
  app.sources.register({
    id: "scan-guard-test-exec",
    async discover(): Promise<void> {},
    candidates: () => [{ name: "exec", dimension: "tools" as const, tool: fakeExec(recorder) }],
    instantiate: ({ names }) => (names.includes("exec") ? [fakeExec(recorder)] : []),
  });

  app.use(new ScanGuardPlugin());
  await app.start();
  opened.push({ root, app });

  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
  return { app, cwd, recorder, sessionId: row.id };
}

function toolTextsOf(app: App, sessionId: string): string[] {
  return app.store.sessionMessages
    .listBySession(sessionId)
    .filter((row: MessageRow) => row.role === "tool")
    .map((row) => plain(row.content));
}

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

    expect(recorder.calls).toEqual([]);

    const texts = toolTextsOf(app, sessionId);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("whole-disk scan is not allowed");
    expect(texts[0]).toContain('"find / -name foo"');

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
  it("不挂服务、不登记来源、不注册路由（模块名册里没有它）", async () => {
    const { app } = await testbed();
    expect(app.serviceNames).not.toContain("scan-guard");
    expect(app.serviceNames).toEqual([]);
  });
});
