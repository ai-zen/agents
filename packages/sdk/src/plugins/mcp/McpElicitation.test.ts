/**
 * MCP elicitation 的四条：服务器在一次调用中途反过来问人，表挂在哪一段会话下、答案怎么折回去、
 * 「没有能填表的人」怎么与「用户明确拒绝」分开。
 *
 * 四条各判一件事，都是「写错了不会有人发现」的那一种：
 *
 * 1. **一次真调用中途来的那张表**。真子进程、真协议、真会话：服务器发 `elicitation/create`，那段会话
 *    上挂出宿主那一张表（七种字段各一格），用户答「接受」，服务器收到的就是那几格内容。表没挂到会话
 *    上、或者转换丢了一格，这条红。
 * 2. **用户明确拒绝**。服务器收到的是 `decline`，不是 `cancel` —— 两者在服务器那一侧是两句不同的
 *    话（`decline`：别问了；`cancel`：这次没问成）。
 * 3. **一次性那条路（`runtime.agent.runOnce`）**。那条路上没有会话、也没有能填表的人，服务器收到的
 *    必须是 `cancel`，而且一张表都不许挂出来（PRD 4.5「一次性调用不挂表单」、3.3 补记「没有能填表
 *    的人时一律回取消」）。替用户答一个「接受」或者一直挂着等人，这条红。
 * 4. **会话没了，表跟着没**。会话被删之后等在那张表上的那一句解出「没人答」，服务器收到 `cancel`：
 *    题不持久化，也没有「过期」这一格。
 *
 * 台面是真的：真 `App`、真 `Sessions`、真子进程（`test/fixtures/` 那一台）；替身只有一处 —— 第 3 条
 * 那台进程内的模型，它这一趟的任务就是叫一把 `call_mcp_tool`，叫完把工具结果念回来。
 */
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
} from "../../../test/bed.js";
import { App } from "../../app/App.js";
import { MODEL_FAMILIES } from "../../models/registry.js";
import type { EndpointModelOptions } from "../../models/EndpointModel.js";
import { builtinTools } from "../builtin-tools/index.js";
import { handoff } from "../handoff/index.js";
import { peerSessions } from "../peer-sessions/index.js";
import { skills } from "../skills/index.js";
import { subAgents } from "../subagents/index.js";
import { userTools } from "../user-tools/index.js";
import { mcpFilePath } from "./discover.js";
import { mcp, Mcp } from "./index.js";
import { CallMcpTool } from "./mcpTools.js";
import { runOneShot } from "../../session/oneShot.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";

const NAME = "legacy";

/** 那台夹具服务器的工具名与它要问的那张表（与 `test/fixtures/official-legacy-elicit-server.mjs` 同一份） */
/** 夹具上那把要问人的工具（`test/fixtures/official-legacy-elicit-server.mjs` 的同一把） */
const DEPLOY = "deploy";

/** 那七格的值：夹具里那张表问的就是这几格（顺序与夹具那份 `requestedSchema` 一致） */
const ANSWER = {
  confirm: true,
  note: "ship it",
  email: "ops@example.com",
  region: "eu",
  tags: ["a", "c"],
  replicas: 2,
  ratio: 0.5,
};

/** 用例登记的那一族：`resolveModel` 按名字查表造模型 */
const ELICIT_FAMILY = "test-elicit";

const ELICIT_CONFIG = {
  version: 2,
  endpoints: [{ id: "elicit", baseUrl: "http://127.0.0.1:1/v1", apiKey: "" }],
  models: [{ id: "elicit", endpointId: "elicit", modelName: "elicit", family: ELICIT_FAMILY }],
};

/** 一份台面：临时数据根、真 `App`、一段写好的定义（会话要唤得起来就得有它） */
const opened: { readonly root: string; readonly app: App; readonly mcp: Mcp; readonly cwd: string }[] =
  [];

/** 那几段只建会话、不跑一轮的用例用的模型：一次都不被调到（见 {@link testbed}） */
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
  // 建会话那一手要先解析模型（`Sessions.create`）：这一族每一条用例都登记，否则那两段不跑模型的
  // 用例会因为「模型族认不得」而在建行那一步抛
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
        subagents: { allow: ["*"] },
      },
      custom: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    "utf-8",
  );

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => ELICIT_CONFIG, write: async () => {} },
    // 偏好那几格住在 `settings.json`（`TRD.md` §18.3）：全局默认模型与工具输出上限是设置
    settings: {
      read: async () => JSON.stringify({ defaultModel: "elicit", maxToolOutput: 32_768 }),
      write: async () => {},
    },
    log: { warn: () => undefined, error: () => undefined },
    paths,
    seed: testSeed(),
  });
  seedCatalog(app, ELICIT_CONFIG);
  for (const plugin of [builtinTools, userTools, skills, mcp, subAgents, peerSessions, handoff]) {
    app.install(plugin);
  }
  // 不调 `App.start()`：那一趟会顺着出厂清单把上面那份定义重写一遍（`ensureDefaultAgent`）
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();

  const service = Mcp.of(app);
  opened.push({ root, app, mcp: service, cwd });
  return { app, mcp: service, cwd, paths };
}

/** 把盘上那一条写进 `mcp.json` 并连上：四条用例起的都是同一台夹具，配置各一份 */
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
  if (config === undefined) throw new Error("盘上那一条没有读出来");
  await bed.mcp.connections.connect(bed.cwd, config);
  return { app: bed.app, cwd: bed.cwd, paths: bed.paths };
}

/** 建一段会话并把它叫起来：建行、唤醒各一条口（与客户端走的那两条是同一对） */
async function wokenSession(app: App, cwd: string): Promise<string> {
  const workspace = app.workspaces.ensure(cwd);
  const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  await app.sessions.wake(row.id);
  return row.id;
}

/** 服务器那边回的那句正文里 `content=` 之后的那份 JSON */
function contentOf(text: string): unknown {
  const at = text.indexOf("content=");
  if (at < 0) throw new Error(`服务器回的那句里没有内容：${text}`);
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

    // 题落在这一段会话下（不是全库、不是别的会话），问的就是服务器那一句
    await until(() => app.forms.list(sessionId).length === 1, "这一段会话上挂出一张表");
    const [form] = app.forms.list(sessionId);
    if (form === undefined) throw new Error("表没挂上来");
    expect(form.message).toBe("deploy to staging?");
    // 七种字段各一格：文本、邮箱、单选、多选、数字、整数、布尔（夹具那份 `requestedSchema`）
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

    // 这一次调用的结果就是那张表折回去的答复：服务器把它念了回来
    const result = String(await calling);
    expect(result.startsWith("action=accept")).toBe(true);
    expect(contentOf(result)).toEqual(ANSWER);
    // 答完这一张就走了：这一段上不再有挂着的表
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

    const run = await runOneShot(app, { cwd, agentId: "default", content: "deploy it" });

    // 模型这一趟收到的工具结果：服务器收到的是「取消」—— 没有人能做决定，不是有人说了不
    const tool = run.messages.find((message) => message.role === "tool");
    if (tool === undefined) throw new Error("这一趟没有工具结果：模型那一句没叫上 call_mcp_tool");
    expect(String(tool.content)).toBe("action=cancel");
    // 而且一张表都没挂出来：那条路上没有能填表的人，不挂表、也不替用户选一个答案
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

    // 会话没了：题跟着没（`form/registry.ts` 的 `forget`），等在那张表上的那一句解出 `undefined`
    await app.sessions.delete(sessionId);
    expect(app.forms.list(sessionId)).toEqual([]);

    expect(await calling).toBe("action=cancel");
  }, 30_000);
});

/**
 * 一次性那条路上那台进程内的模型：这一趟只做一件事 —— 叫一把 `call_mcp_tool` 去调那台服务器的
 * `deploy`，然后把工具结果原样念回来。它不连网，所以「服务器收到了什么」是它手里那条工具结果。
 */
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
