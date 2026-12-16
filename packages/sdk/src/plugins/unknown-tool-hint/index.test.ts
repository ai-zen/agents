/**
 * `onUnknownTool` 那一颗：今天那三档照旧，另加一支 `mcp__<server>__<method>` 的别名调用
 *（`dev-docs/ledger/TODO.md` 第一节第 6 条）。
 *
 * 这一份用例判的是**模型读到的那一句**（不是「没抛错」），因为那三句错各自引着模型去做一件不同的事：
 * 去改方法名、去改权限、还是去 `load_mcp`。混成一句（尤其混进「工具不存在」）就是把模型引到错误的方向。
 *
 * 台面是真的：真 `App`（真的装配、真的权限四维、真的 `mcp` 那一模块）、真的子进程夹具
 * （`test/fixtures/` 里那两台官方 server SDK 搭的服务器）。只有两处是替身：
 *
 * - 模型是一格不发的 `NoRequestModel`（这一颗中间件只从执行体上读 `cwd` / `sessionId` / `model`，
 *   一次请求都不发）；
 * - 「模型点名了一把工具」这一步直接调 `app.pipelines.hooks().onUnknownTool`（内核那一档钩子就是它，
 *   `availableTools` 交的是装配交出来的那一份），不跑一轮对话。
 *
 * 会话行是真的建出来的（`mcps` 维那一问从 `sessionId` 查到它名下那条定义），装配也按那一条定义算 ——
 * 所以「`tools` 维关掉 `call_mcp_tool`」与「`mcps` 维不放行这一台」两条走的是产品同一套筛。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Agent, Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration, Tool } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import {
  seedCatalog,
  stdioServer,
  testbed,
  toolContext,
  writeServers,
  type McpTestbed,
} from "../../../test/bed.js";
import { mcpFilePath } from "../mcp/discover.js";
import { CALL_MCP_TOOL } from "../mcp/mcpTools.js";
import { unknownToolHint } from "./index.js";

/** 夹具那一台（`test/fixtures/official-legacy-elicit-server.mjs`：工具是 `deploy` 与 `quiet`） */
const NAME = "legacy";

/** 装配时模型的事实：看得见图、会发工具调用 —— 与一台真助手的读数同一档 */
const MODEL: ModelDeclaration = { input: ["text", "image"], tools: true };

/** 定义上那四维放行名单的缺省那一份：工具与 MCP 全开、技能与子代理一个不给 */
const ALLOW_ALL = {
  tools: { allow: ["*"] },
  skills: { allow: [] },
  mcps: { allow: ["*"] },
  subagents: { allow: [] },
};

/**
 * 一段会话要有一台模型才建得出那一行（`Sessions.create` 会解析它）：这一份用例里它只被解析出来、
 * 一次都没被跑过（端点指着一个没人听的地址，与 `testSeed` 里那一台同一个做法）。
 */
const CATALOG = {
  endpoints: [{ id: "nowhere", baseUrl: "http://127.0.0.1:1/v1", apiKey: "alias-test" }],
  models: [
    { id: "nowhere", endpointId: "nowhere", modelName: "nowhere", family: "chat-completions" },
  ],
};

/** 工具定义清单的那一份快照：断的是「一个字都没改」（这一份住在本目录下） */
const SNAPSHOT = new URL("./tool-definitions.json", import.meta.url);

/** 这一份用例起过的台面：`afterEach` 逐个断连接、删临时数据根 */
const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

/** 这一份用例不发请求：别名那一路只从执行体上读 `cwd` / `sessionId` / `model.declaration` */
class NoRequestModel extends Model {
  readonly id = "no-request";
  readonly declaration: ModelDeclaration = MODEL;

  protected formatBody(_request: ChatRequest): never {
    throw new Error("NoRequestModel 不发请求：这一份用例不该走到发请求那一步");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("NoRequestModel 不发请求：这一份用例不该走到发请求那一步");
  }
  protected formatStream(): never {
    throw new Error("NoRequestModel 不发请求：这一份用例不该走到发请求那一步");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

interface Bench {
  readonly bed: McpTestbed;
  /** 这一段会话的 id：`mcps` 维那一问从它查到那一条定义 */
  readonly sessionId: string;
  /** 装配交出来的那一份工具（`availableTools`） */
  readonly tools: readonly Tool[];
}

/**
 * 一份台面：盘上一条定义（四维权限可换）＋ 若干台夹具服务器 ＋ 一段会话行 ＋ 一次真装配。
 *
 * 定义写在盘上再 `definitions.load()`，与 `Sessions.assemblyRequest` 读的是同一格；装配用的权限就是
 * 那条定义上的四维 —— 所以「关掉某个维度」在这份用例里是真关掉了，不是另写一份判据。
 */
async function bench(options?: {
  readonly permissions?: Record<string, unknown>;
  readonly servers?: Readonly<Record<string, unknown>>;
}): Promise<Bench> {
  const bed = await testbed("agents-mcp-alias-");
  beds.push(bed);
  seedCatalog(bed.app, CATALOG);
  await bed.app.config.reload();
  await mkdir(bed.paths.agentsDir, { recursive: true });
  await writeFile(
    join(bed.paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "MCP alias testbed",
      modelId: "nowhere",
      messages: [{ role: "system", content: "You are the MCP alias testbed assistant." }],
      permissions: options?.permissions ?? ALLOW_ALL,
    }),
    "utf-8",
  );
  await bed.app.definitions.load();
  await writeServers(
    mcpFilePath("workspace", bed.cwd, bed.paths),
    options?.servers ?? { [NAME]: stdioServer("official-legacy-elicit-server.mjs", "alias") },
  );
  // 宿主装的那一颗（`packages/host/src/index.ts`）：用例台面那一组里没有它，这里装上
  bed.app.install(unknownToolHint);

  const workspace = bed.app.workspaces.ensure(bed.cwd);
  const row = bed.app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
  const opened = await bed.app.workspaces.open(workspace.id);
  const definition = bed.app.definitions.get("default");
  if (definition === undefined) throw new Error("盘上那一条定义没有读出来");
  const assembly = opened.assembly({
    model: MODEL,
    permissions: definition.permissions,
    shape: "human",
  });
  return { bed, sessionId: row.id, tools: assembly.tools };
}

/** 模型点名了一把工具：交回这一档给它的那一句 */
async function ask(bench: Bench, name: string, args = "{}"): Promise<string> {
  const agent = new Agent({
    model: new NoRequestModel(),
    cwd: bench.bed.cwd,
    sessionId: bench.sessionId,
  });
  const reply = await bench.bed.app.pipelines.hooks().onUnknownTool?.({
    agent,
    toolCall: { id: "call-1", type: "function", function: { name, arguments: args } },
    availableTools: [...bench.tools],
  });
  return String(reply);
}

describe("工具定义清单", () => {
  it("配着 MCP 服务器时交出去的那一份与快照逐字节相同，里面一个 mcp__ 名字都没有", async () => {
    const { tools } = await bench();

    const definitions = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));

    // ① 逐字节：这一份清单是模型看见的那三格（名字、描述、参数结构），别名那一支一个字都不许改它。
    //    比的是同一串：快照那份按同一种序列化折回去，键的次序也一起比 —— 快照文件本身按 prettier
    //    那样排（短数组占一行），那一份排版不是「模型面前那份字节」
    const snapshot = JSON.parse(await readFile(SNAPSHOT, "utf-8"));
    expect(JSON.stringify(definitions)).toBe(JSON.stringify(snapshot));
    // ② 没有哪一个「每台服务器的方法」被写进清单
    expect(definitions.filter((definition) => definition.name.startsWith("mcp__"))).toEqual([]);
    // ③ 那一台服务器的方法只能从 `load_mcp` 交回的清单里看见（清单本身没被这一笔动过）
    expect(definitions.map((definition) => definition.name)).toContain(CALL_MCP_TOOL);
  });
});

describe("别名调用 mcp__<server>__<method>", () => {
  it("调得通，结果与走 call_mcp_tool 是同一句，且不必先 load_mcp", async () => {
    const { bed, sessionId, tools } = await bench();

    const byAlias = await ask({ bed, sessionId, tools }, "mcp__legacy__quiet");
    expect(byAlias).toBe("nothing asked");
    // 别名的这一支是懒连的：一次 `load_mcp` 都没调过，连接已经建起来了
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");

    // 同一个装配里的 `call_mcp_tool`：同一份参数、同一条路，交回同一句
    const callTool = tools.find((tool) => tool.name === CALL_MCP_TOOL);
    if (callTool === undefined) throw new Error("装配里没有 call_mcp_tool");
    const byCall = await callTool.call(
      { server: NAME, tool: "quiet", arguments: "{}" },
      toolContext({ cwd: bed.cwd, sessionId }),
    );
    expect(byCall).toBe(byAlias);
  });

  it("参数原样递给服务器：本地不校验那一份 schema", async () => {
    const { bed, sessionId, tools } = await bench();

    // `quiet` 的 schema 是一份空对象；多给的键照旧递过去（服务器按自己那份 schema 判，我们不看）
    const reply = await ask({ bed, sessionId, tools }, "mcp__legacy__quiet", '{"notInSchema":1}');
    expect(reply).toBe("nothing asked");
  });

  it("服务器不认识：说没有这个名字的服务器，并列出已知的那几台", async () => {
    const { bed, sessionId, tools } = await bench();

    expect(await ask({ bed, sessionId, tools }, "mcp__nope__search")).toBe(
      'Tool "mcp__nope__search" does not exist. Cannot call it as an MCP alias: no MCP server name starts "nope__search". Known servers: legacy.',
    );
  });

  it("方法不认识：说这一台没有这个方法，并列出它有的是哪些", async () => {
    const { bed, sessionId, tools } = await bench();

    expect(await ask({ bed, sessionId, tools }, "mcp__legacy__search")).toBe(
      'Tool "mcp__legacy__search" does not exist. Cannot call it as an MCP alias: MCP server "legacy" does not have a method named "search". Methods: deploy, quiet.',
    );
  });

  it("不带 mcp__ 前缀的未知名字照旧走今天那三档：配了 MCP 那一档提一句这个别名形式", async () => {
    const { bed, sessionId, tools } = await bench();

    expect(await ask({ bed, sessionId, tools }, "search_docs")).toBe(
      'Tool "search_docs" does not exist. To call MCP tools, use call_mcp_tool, or name the tool as "mcp__<server>__<method>".',
    );
  });

  it("这个目录上一台 MCP 服务器都没有：不带前缀的仍只说工具不存在，带前缀的说没有这个名字的服务器", async () => {
    const { bed, sessionId, tools } = await bench({ servers: {} });

    expect(await ask({ bed, sessionId, tools }, "search_docs")).toBe(
      'Tool "search_docs" does not exist.',
    );
    expect(await ask({ bed, sessionId, tools }, "mcp__legacy__quiet")).toBe(
      'Tool "mcp__legacy__quiet" does not exist. Cannot call it as an MCP alias: no MCP server name starts "legacy__quiet". Known servers: (none).',
    );
  });
});

describe("别名调用与 call_mcp_tool 共用一套权限，两维一起判", () => {
  it("`tools` 维关了 call_mcp_tool：别名不通，那一句点名是 tools 维挡的", async () => {
    const { bed, sessionId, tools } = await bench({
      permissions: { ...ALLOW_ALL, tools: { deny: [CALL_MCP_TOOL] } },
    });

    // 这一份装配里那一把工具真的不在（判据是它，不是我们另抄一份权限表）
    expect(tools.some((tool) => tool.name === CALL_MCP_TOOL)).toBe(false);
    expect(await ask({ bed, sessionId, tools }, "mcp__legacy__quiet")).toBe(
      'Tool "mcp__legacy__quiet" does not exist. Cannot call it as an MCP alias: the "tools" permission does not allow "call_mcp_tool" — adjust permissions if you need to use MCP tools.',
    );
    // 一次都没连：它没走到那一步
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("disconnected");
  });

  it("`mcps` 维不放行这一台：别名不通，那一句点名是 mcps 维挡的，且不列它的方法", async () => {
    const { bed, sessionId, tools } = await bench({
      permissions: { ...ALLOW_ALL, mcps: { allow: [] } },
    });

    // `call_mcp_tool` 这一把还在（tools 维没关它）：挡下来的只能是 `mcps` 维
    expect(tools.some((tool) => tool.name === CALL_MCP_TOOL)).toBe(true);
    const reply = await ask({ bed, sessionId, tools }, "mcp__legacy__quiet");
    expect(reply).toBe(
      'Tool "mcp__legacy__quiet" does not exist. Cannot call it as an MCP alias: the "mcps" permission does not allow the MCP server "legacy".',
    );
    // 被拒的那一台不披露它的方法清单，也不去连它
    expect(reply).not.toContain("deploy");
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("disconnected");
  });
});

describe("解析：最长前缀匹配，剩下的整段算方法", () => {
  it("服务器名里含 __：`mcp__legacy__two__quiet` 认的是 legacy__two 这台，方法 quiet", async () => {
    const { bed, sessionId, tools } = await bench({
      servers: {
        legacy: stdioServer("official-legacy-elicit-server.mjs", "alias-short"),
        legacy__two: stdioServer("official-legacy-elicit-server.mjs", "alias-long"),
      },
    });

    // 取了最短那一台的话，方法会读成 `two__quiet`，回的就是「legacy 没有这个方法」那一句
    expect(await ask({ bed, sessionId, tools }, "mcp__legacy__two__quiet")).toBe("nothing asked");
    // 只碰了长名字那一台：短名字那一台一次都没被连上
    expect(bed.mcp.connections.state(bed.cwd, "legacy__two")).toBe("connected");
    expect(bed.mcp.connections.state(bed.cwd, "legacy")).toBe("disconnected");
  });

  it("方法名里含 __：`mcp__legacy__deploy__extra` 认的是 legacy 的 deploy__extra 这个方法", async () => {
    const { bed, sessionId, tools } = await bench();

    expect(await ask({ bed, sessionId, tools }, "mcp__legacy__deploy__extra")).toBe(
      'Tool "mcp__legacy__deploy__extra" does not exist. Cannot call it as an MCP alias: MCP server "legacy" does not have a method named "deploy__extra". Methods: deploy, quiet.',
    );
  });
});
