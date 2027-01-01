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
import { UnknownToolHintPlugin } from "./index.js";

const NAME = "legacy";

const MODEL: ModelDeclaration = { input: ["text", "image"], tools: true };

const ALLOW_ALL = {
  tools: { allow: ["*"] },
  skills: { allow: [] },
  mcps: { allow: ["*"] },
};

const CATALOG = {
  endpoints: [{ id: "nowhere", base_url: "http://127.0.0.1:1/v1", api_key: "alias-test" }],
  text_models: [
    { id: "nowhere", endpoint_id: "nowhere", model_name: "nowhere", family: "chat-completions" },
  ],
};

const SNAPSHOT = new URL("../../../test/fixtures/tool-definitions.json", import.meta.url);

const beds: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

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

  readonly session_id: string;

  readonly tools: readonly Tool[];
}

async function bench(options?: {
  readonly permissions?: Record<string, unknown>;
  readonly servers?: Readonly<Record<string, unknown>>;
}): Promise<Bench> {
  const bed = await testbed("agents-mcp-alias-", { start: false });
  beds.push(bed);
  await seedCatalog(bed.paths, CATALOG);
  await writeServers(
    mcpFilePath("workspace", bed.cwd, bed.paths),
    options?.servers ?? { [NAME]: stdioServer("official-legacy-elicit-server.mjs", "alias") },
  );
  bed.app.use(new UnknownToolHintPlugin());
  await bed.app.start();
  await mkdir(bed.paths.agentsDir, { recursive: true });
  await writeFile(
    join(bed.paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "MCP alias testbed",
      model_id: "nowhere",
      messages: [{ role: "system", content: "You are the MCP alias testbed assistant." }],
      permissions: options?.permissions ?? ALLOW_ALL,
    }),
    "utf-8",
  );
  await bed.app.agents.load();

  const workspace = await bed.app.workspaces.ensure(bed.cwd);
  const row = await bed.app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
  const opened = await bed.app.workspaces.open(workspace.id);
  const definition = bed.app.agents.get("default");
  if (definition === undefined) throw new Error("盘上那条定义没有读出来");
  const assembly = await opened.assembly({
    model: MODEL,
    permissions: definition.permissions,
    shape: "human",
  });
  return { bed, session_id: row.id, tools: assembly.tools };
}

async function ask(bench: Bench, name: string, args = "{}"): Promise<string> {
  const agent = new Agent({
    model: new NoRequestModel(),
    cwd: bench.bed.cwd,
    session_id: bench.session_id,
  });
  const reply = await bench.bed.app.pipelines.hooks().onUnknownTool?.({
    agent,
    tool_call: { id: "call-1", type: "function", function: { name, arguments: args } },
    available_tools: [...bench.tools],
    signal: new AbortController().signal,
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

    const snapshot = JSON.parse(await readFile(SNAPSHOT, "utf-8"));
    expect(JSON.stringify(definitions)).toBe(JSON.stringify(snapshot));

    expect(definitions.filter((definition) => definition.name.startsWith("mcp__"))).toEqual([]);

    expect(definitions.map((definition) => definition.name)).toContain(CALL_MCP_TOOL);
  });
});

describe("别名调用 mcp__<server>__<method>", () => {
  it("调得通，结果与走 call_mcp_tool 是同一句，且不必先 load_mcp", async () => {
    const { bed, session_id, tools } = await bench();

    const byAlias = await ask({ bed, session_id, tools }, "mcp__legacy__quiet");
    expect(byAlias).toBe("nothing asked");

    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("connected");

    const callTool = tools.find((tool) => tool.name === CALL_MCP_TOOL);
    if (callTool === undefined) throw new Error("装配里没有 call_mcp_tool");
    const byCall = await callTool.call(
      { server: NAME, tool: "quiet", arguments: "{}" },
      toolContext({ cwd: bed.cwd, session_id }),
    );
    expect(byCall).toBe(byAlias);
  });

  it("参数原样递给服务器：本地不校验那一份 schema", async () => {
    const { bed, session_id, tools } = await bench();

    const reply = await ask({ bed, session_id, tools }, "mcp__legacy__quiet", '{"notInSchema":1}');
    expect(reply).toBe("nothing asked");
  });

  it("服务器不认识：说没有这个名字的服务器，并列出已知的那几台", async () => {
    const { bed, session_id, tools } = await bench();

    expect(await ask({ bed, session_id, tools }, "mcp__nope__search")).toBe(
      'Tool "mcp__nope__search" does not exist. Cannot call it as an MCP alias: no MCP server name starts "nope__search". Known servers: legacy.',
    );
  });

  it("方法不认识：说这一台没有这个方法，并列出它有的是哪些", async () => {
    const { bed, session_id, tools } = await bench();

    expect(await ask({ bed, session_id, tools }, "mcp__legacy__search")).toBe(
      'Tool "mcp__legacy__search" does not exist. Cannot call it as an MCP alias: MCP server "legacy" does not have a method named "search". Methods: deploy, quiet.',
    );
  });

  it("不带 mcp__ 前缀的未知名字照旧走今天那三档：配了 MCP 那一档提一句这个别名形式", async () => {
    const { bed, session_id, tools } = await bench();

    expect(await ask({ bed, session_id, tools }, "search_docs")).toBe(
      'Tool "search_docs" does not exist. To call MCP tools, use call_mcp_tool, or name the tool as "mcp__<server>__<method>".',
    );
  });

  it("这个目录上一台 MCP 服务器都没有：不带前缀的仍只说工具不存在，带前缀的说没有这个名字的服务器", async () => {
    const { bed, session_id, tools } = await bench({ servers: {} });

    expect(await ask({ bed, session_id, tools }, "search_docs")).toBe(
      'Tool "search_docs" does not exist.',
    );
    expect(await ask({ bed, session_id, tools }, "mcp__legacy__quiet")).toBe(
      'Tool "mcp__legacy__quiet" does not exist. Cannot call it as an MCP alias: no MCP server name starts "legacy__quiet". Known servers: (none).',
    );
  });
});

describe("别名调用与 call_mcp_tool 共用一套权限，两维一起判", () => {
  it("`tools` 维关了 call_mcp_tool：别名不通，那一句点名是 tools 维挡的", async () => {
    const { bed, session_id, tools } = await bench({
      permissions: { ...ALLOW_ALL, tools: { deny: [CALL_MCP_TOOL] } },
    });

    expect(tools.some((tool) => tool.name === CALL_MCP_TOOL)).toBe(false);
    expect(await ask({ bed, session_id, tools }, "mcp__legacy__quiet")).toBe(
      'Tool "mcp__legacy__quiet" does not exist. Cannot call it as an MCP alias: the "tools" permission does not allow "call_mcp_tool" — adjust permissions if you need to use MCP tools.',
    );

    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("disconnected");
  });

  it("`mcps` 维不放行这一台：别名不通，那一句点名是 mcps 维挡的，且不列它的方法", async () => {
    const { bed, session_id, tools } = await bench({
      permissions: { ...ALLOW_ALL, mcps: { allow: [] } },
    });

    expect(tools.some((tool) => tool.name === CALL_MCP_TOOL)).toBe(true);
    const reply = await ask({ bed, session_id, tools }, "mcp__legacy__quiet");
    expect(reply).toBe(
      'Tool "mcp__legacy__quiet" does not exist. Cannot call it as an MCP alias: the "mcps" permission does not allow the MCP server "legacy".',
    );

    expect(reply).not.toContain("deploy");
    expect(bed.mcp.connections.state(bed.cwd, NAME)).toBe("disconnected");
  });
});

describe("解析：最长前缀匹配，剩下的整段算方法", () => {
  it("服务器名里含 __：`mcp__legacy__two__quiet` 认的是 legacy__two 这台，方法 quiet", async () => {
    const { bed, session_id, tools } = await bench({
      servers: {
        legacy: stdioServer("official-legacy-elicit-server.mjs", "alias-short"),
        legacy__two: stdioServer("official-legacy-elicit-server.mjs", "alias-long"),
      },
    });

    expect(await ask({ bed, session_id, tools }, "mcp__legacy__two__quiet")).toBe("nothing asked");

    expect(bed.mcp.connections.state(bed.cwd, "legacy__two")).toBe("connected");
    expect(bed.mcp.connections.state(bed.cwd, "legacy")).toBe("disconnected");
  });

  it("方法名里含 __：`mcp__legacy__deploy__extra` 认的是 legacy 的 deploy__extra 这个方法", async () => {
    const { bed, session_id, tools } = await bench();

    expect(await ask({ bed, session_id, tools }, "mcp__legacy__deploy__extra")).toBe(
      'Tool "mcp__legacy__deploy__extra" does not exist. Cannot call it as an MCP alias: MCP server "legacy" does not have a method named "deploy__extra". Methods: deploy, quiet.',
    );
  });
});
