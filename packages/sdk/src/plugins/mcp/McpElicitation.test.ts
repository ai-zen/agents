import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import {
  pathsUnder,
  stdioServer,
  tempDir,
  testSeed,
  toolContext,
  until,
  writeServers,
  seedCatalog,
  writeSettings,
} from "../../../test/bed.js";
import { App } from "../../app/App.js";
import { MODEL_FAMILIES } from "../../modules/models/registry.js";
import type { EndpointModelOptions } from "../../modules/models/EndpointModel.js";
import { BuiltinToolsPlugin } from "../builtin-tools/index.js";
import { HandoffPlugin } from "../handoff/index.js";
import { PeerSessionsPlugin } from "../peer-sessions/index.js";
import { SkillsPlugin } from "../skills/index.js";
import { UserToolsPlugin } from "../user-tools/index.js";
import { mcpFilePath } from "./discover.js";
import { McpPlugin } from "./index.js";
import { Mcp } from "./Mcp.js";
import { CallMcpTool } from "./mcpTools.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { DefinitionsPlugin } from "../definitions/index.js";
import { ConfigPlugin } from "../config/index.js";
import { SettingsPlugin } from "../settings/index.js";

const NAME = "legacy";

const DEPLOY = "deploy";

const ANSWER = {
  confirm: true,
  note: "ship it",
  email: "ops@example.com",
  region: "eu",
  tags: ["a", "c"],
  replicas: 2,
  ratio: 0.5,
};

const ELICIT_FAMILY = "test-elicit";

const ELICIT_CONFIG = {
  version: 2,
  endpoints: [{ id: "elicit", baseUrl: "http://127.0.0.1:1/v1", apiKey: "" }],
  models: [{ id: "elicit", endpointId: "elicit", modelName: "elicit", family: ELICIT_FAMILY }],
};

const opened: {
  readonly root: string;
  readonly app: App;
  readonly mcp: Mcp;
  readonly cwd: string;
}[] = [];

let idleModel: Model | undefined;

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.mcp.close();
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

async function testbed(model?: Model): Promise<{
  readonly app: App;
  readonly mcp: Mcp;
  readonly cwd: string;
  readonly paths: ReturnType<typeof pathsUnder>;
}> {
  const used = model ?? (idleModel ??= new DeployOnceModel());
  MODEL_FAMILIES[ELICIT_FAMILY] = function () {
    return used;
  } as unknown as new (input: EndpointModelOptions) => Model;

  const root = await tempDir("agents-mcp-elicit-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Elicitation testbed",
      messages: [{ role: "system", content: "You are the elicitation testbed assistant." }],
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: ["*"] },
        mcps: { allow: ["*"] },
      },
      custom: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ defaultModel: "elicit", maxToolOutput: 32_768 }));

  const app = new App({
    log: { warn: () => undefined, error: () => undefined },
    paths,
    seed: testSeed(),
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  seedCatalog(store, ELICIT_CONFIG);
  for (const plugin of [
    new BuiltinToolsPlugin(),
    new UserToolsPlugin(),
    new SkillsPlugin(),
    new McpPlugin(),
    new PeerSessionsPlugin(),
    new HandoffPlugin(),
  ]) {
    app.use(plugin);
  }

  await app.start();

  const service = app.mcp;
  if (service === undefined) throw new Error("这根上没有 app.mcp：用例装的那一颗不见了");
  opened.push({ root, app, mcp: service, cwd });
  return { app, mcp: service, cwd, paths };
}

async function connected(
  tag: string,
  model?: Model,
): Promise<{
  readonly app: App;
  readonly cwd: string;
  readonly paths: ReturnType<typeof pathsUnder>;
}> {
  const bed = await testbed(model);
  await writeServers(mcpFilePath("workspace", bed.cwd, bed.paths), {
    [NAME]: stdioServer("official-legacy-elicit-server.mjs", `mcp-elicit-${tag}`),
  });
  const [config] = await bed.mcp.config.servers(bed.cwd);
  if (config === undefined) throw new Error("盘上那条记录没有读出来");
  await bed.mcp.connections.connect(bed.cwd, config);
  return { app: bed.app, cwd: bed.cwd, paths: bed.paths };
}

async function wokenSession(app: App, cwd: string): Promise<string> {
  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  await app.sessions.wake(row.id);
  return row.id;
}

function contentOf(text: string): unknown {
  const at = text.indexOf("content=");
  if (at < 0) throw new Error(`服务器回的那句话里没有内容：${text}`);
  return JSON.parse(text.slice(at + "content=".length));
}

describe("服务器在一次调用中途要人填一张表", () => {
  it("那张表挂在发起调用的那段会话下；答「接受」之后服务器收到的就是那几格内容", async () => {
    const { app, cwd } = await connected("accept");
    const sessionId = await wokenSession(app, cwd);

    const calling = new CallMcpTool(app, [NAME]).call(
      { server: NAME, tool: DEPLOY, arguments: '{"env":"staging"}' },
      toolContext({ cwd, sessionId }),
    );

    await until(() => app.forms.list(sessionId).length === 1, "这一段会话上挂出一张表");
    const [form] = app.forms.list(sessionId);
    if (form === undefined) throw new Error("表没挂上来");
    expect(form.message).toBe("deploy to staging?");

    expect(form.requestedSchema).toEqual({
      type: "object",
      required: ["confirm"],
      properties: {
        confirm: { type: "boolean", title: "Confirm" },
        note: { type: "string", title: "Note" },
        email: { type: "string", title: "Email", format: "email" },
        region: {
          type: "string",
          title: "Region",
          enum: ["eu", "us"],
          enumNames: ["Europe", "United States"],
        },
        tags: {
          type: "array",
          title: "Tags",
          items: { type: "string", enum: ["a", "b", "c"] },
        },
        replicas: { type: "integer", title: "Replicas", minimum: 1, maximum: 5 },
        ratio: { type: "number", title: "Ratio" },
      },
    });

    app.forms.answer(form.id, { action: "accept", content: ANSWER });

    const result = String(await calling);
    expect(result.startsWith("action=accept")).toBe(true);
    expect(contentOf(result)).toEqual(ANSWER);

    expect(app.forms.list(sessionId)).toEqual([]);
  }, 30_000);

  it("用户明确拒绝：服务器收到的是 decline，不是 cancel", async () => {
    const { app, cwd } = await connected("decline");
    const sessionId = await wokenSession(app, cwd);

    const calling = new CallMcpTool(app, [NAME]).call(
      { server: NAME, tool: DEPLOY, arguments: '{"env":"prod"}' },
      toolContext({ cwd, sessionId }),
    );
    await until(() => app.forms.list(sessionId).length === 1, "这一段会话上挂出一张表");
    const [form] = app.forms.list(sessionId);
    if (form === undefined) throw new Error("表没挂上来");

    app.forms.answer(form.id, { action: "decline" });

    expect(await calling).toBe("action=decline");
  }, 30_000);

  it("一次性那条路（`runtime.agent.runOnce`）：没有会话就没有表，服务器收到的是 cancel", async () => {
    const { app, cwd } = await connected("once", new DeployOnceModel());

    const forms: unknown[] = [];
    app.events.on("form.requested", (event) => {
      forms.push(event);
    });

    const run = await app.sessions.runOneShot({ cwd, agentId: "default", content: "deploy it" });

    const tool = run.messages.find((message) => message.role === "tool");
    if (tool === undefined) throw new Error("这次运行没有工具结果：模型那句话没叫上 call_mcp_tool");
    expect(String(tool.content)).toBe("action=cancel");

    expect(forms).toEqual([]);
  }, 30_000);

  it("会话被删：等在那张表上的那一句解出「没人答」，服务器收到 cancel", async () => {
    const { app, cwd } = await connected("gone");
    const sessionId = await wokenSession(app, cwd);

    const calling = new CallMcpTool(app, [NAME]).call(
      { server: NAME, tool: DEPLOY, arguments: '{"env":"staging"}' },
      toolContext({ cwd, sessionId }),
    );
    await until(() => app.forms.list(sessionId).length === 1, "这一段会话上挂出一张表");

    await app.sessions.delete(sessionId);
    expect(app.forms.list(sessionId)).toEqual([]);

    expect(await calling).toBe("action=cancel");
  }, 30_000);
});

class DeployOnceModel extends Model<{ onopen?: () => void }> {
  readonly id = "elicit-once";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  async *run(request: ChatRequest): AsyncIterable<AgentNS.Delta> {
    const tool = request.messages.find((message) => message.role === "tool");
    if (tool !== undefined) {
      yield { content: String(tool.content) };
      return;
    }
    yield {
      tool_calls: [
        {
          type: "function",
          index: 0,
          id: "call-deploy",
          function: {
            name: "call_mcp_tool",
            arguments: JSON.stringify({
              server: NAME,
              tool: DEPLOY,
              arguments: JSON.stringify({ env: "staging" }),
            }),
          },
        },
      ],
    };
    yield { content: "" };
  }

  protected formatBody(): unknown {
    throw new Error("DeployOnceModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("DeployOnceModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("DeployOnceModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}
