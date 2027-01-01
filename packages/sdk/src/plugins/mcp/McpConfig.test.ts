import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import type { Paths } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import type { Translations } from "../../app/translator/Translations.js";
import type { Translator } from "../../app/translator/index.js";
import { passThrough } from "../../app/translator/index.js";
import { MCP_LAYERS, type McpLayer, type McpServer } from "./records.js";
import { mcpFilePath } from "./discover.js";
import { McpConfig } from "./McpConfig.js";
import { pathsUnder, readJson, tempDir, writeJson, writeServers } from "../../../test/bed.js";

const roots: string[] = [];

// 这一组只看中文源串（键就是源串本身），所以直接给一个不翻译的 t。
const fakeTranslator: Translator = passThrough;

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface Bench {
  readonly cwd: string;
  readonly paths: Paths;
  readonly mcp: McpConfig;

  readonly lines: string[];

  fileOf(layer: McpLayer): string;
}

async function bench(): Promise<Bench> {
  const root = await tempDir("agents-mcp-config-");
  roots.push(root);
  const cwd = `${root}/project`;
  const paths = pathsUnder(root);
  const captured = captureLog();
  return {
    cwd,
    paths,
    lines: captured.lines,
    mcp: new McpConfig({
      paths,
      log: captured.log,
      translator: { t: fakeTranslator } as unknown as Translations,
    }),
    fileOf: (layer) => mcpFilePath(layer, cwd, paths),
  };
}

function captureLog(): { lines: string[]; log: Log } {
  const lines: string[] = [];
  const push = (line: string): void => {
    lines.push(line);
  };
  return { lines, log: { info: push, warn: push, error: push } };
}

async function exists(file: string): Promise<boolean> {
  return await stat(file).then(
    () => true,
    () => false,
  );
}

describe("McpConfig 读五层", () => {
  it("五层各写一台：合并出来的清单从近层到远层，每条带着它所在的层与那个文件", async () => {
    const { mcp, cwd, paths, fileOf } = await bench();
    await writeServers(fileOf("workspace"), { alpha: { command: "node", args: ["a"] } });
    await writeServers(fileOf("workspaceAiZen"), { beta: { url: "https://b/mcp" } });
    await writeServers(fileOf("workspaceAgents"), { gamma: { command: "node" } });
    await writeServers(fileOf("user"), { delta: { command: "node" } });
    await writeServers(fileOf("userAgents"), { epsilon: { command: "node" } });

    const servers = await mcp.servers(cwd);
    expect(servers.map((server) => server.id)).toEqual([
      "alpha",
      "beta",
      "gamma",
      "delta",
      "epsilon",
    ]);

    const entries = await mcp.entries(cwd);
    expect(entries.map((entry) => entry.layer)).toEqual([
      "workspace",
      "workspaceAiZen",
      "workspaceAgents",
      "user",
      "userAgents",
    ]);
    expect(entries.map((entry) => entry.path)).toEqual(
      MCP_LAYERS.map((layer) => mcpFilePath(layer, cwd, paths)),
    );
  });

  it("同一条服务器写在两层：近层那一份赢，远层那份一个字段都不生效（清单里只有一条）", async () => {
    const { mcp, cwd, fileOf } = await bench();
    await writeServers(fileOf("user"), { github: { command: "node", args: ["far"] } });
    await writeServers(fileOf("workspace"), { github: { command: "node", args: ["near"] } });

    expect(await mcp.servers(cwd)).toEqual([
      { id: "github", transport: "stdio", command: "node", args: ["near"] },
    ]);

    const entries = await mcp.entries(cwd);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.layer).toBe("workspace");
    expect(entries[0]?.path).toBe(fileOf("workspace"));
  });

  it("近层写成停用的那一条仍然占住名字：远层同名的会上不来，它也不在可连清单里", async () => {
    const { mcp, cwd, fileOf } = await bench();
    await writeServers(fileOf("user"), { github: { command: "node", args: ["far"] } });
    await writeServers(fileOf("workspace"), {
      github: { command: "node", args: ["near"], disabled: true },
    });

    expect(await mcp.servers(cwd)).toEqual([]);

    const entries = await mcp.entries(cwd);
    expect(entries.map((entry) => entry.layer)).toEqual(["workspace"]);
    expect(entries[0]?.server).toEqual({
      id: "github",
      transport: "stdio",
      command: "node",
      args: ["near"],
      disabled: true,
    });
  });

  it("传输方式：三个别名都认，认不出来按 command / url 推断，两样都没有的占住名字但不算能连", async () => {
    const { mcp, cwd, fileOf } = await bench();
    await writeServers(fileOf("workspace"), {
      stdioOne: { command: "npx" },
      httpOne: { url: "https://h.example/mcp" },
      sseOne: { transportType: "sse", url: "https://s.example/sse" },
      httpTwo: { type: "http", url: "https://h2.example/mcp" },
      wrongAlias: { type: "grpc", command: "/bin/true" },
      nothing: { description: "只有一句说明，没有可推的东西" },
    });

    const servers = await mcp.servers(cwd);
    expect(servers.map((server) => [server.id, server.transport])).toEqual([
      ["stdioOne", "stdio"],
      ["httpOne", "http"],
      ["sseOne", "sse"],
      ["httpTwo", "http"],

      ["wrongAlias", "stdio"],
    ]);

    const entries = await mcp.entries(cwd);
    expect(entries.map((entry) => entry.server.id)).toContain("nothing");
    expect(entries.find((entry) => entry.server.id === "nothing")?.server).toEqual({
      id: "nothing",
      description: "只有一句说明，没有可推的东西",
    });
  });

  it("文件里 JSON 解不开的那一层当空层并记一句，其余各层照常合并", async () => {
    const { mcp, cwd, fileOf, lines } = await bench();
    await writeServers(fileOf("workspace"), { alpha: { command: "node" } });
    const userFile = fileOf("user");
    await mkdir(`${userFile.slice(0, userFile.lastIndexOf("/"))}`, { recursive: true });
    await writeFile(userFile, '{ "mcp_servers": {', "utf-8");

    const servers = await mcp.servers(cwd);

    expect(servers.map((server) => server.id)).toEqual(["alpha"]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[mcp] ");
    expect(lines[0]).toContain(`Cannot parse "${userFile}"`);
    expect(lines[0]).toContain("this layer contributes nothing");
  });

  it("mcp_servers 不是对象的那一层当空层并记一句，不把整份清单拖坏", async () => {
    const { mcp, cwd, fileOf, lines } = await bench();
    await writeServers(fileOf("workspaceAiZen"), { beta: { command: "node" } });
    const agentsFile = fileOf("workspaceAgents");
    await writeJson(agentsFile, { mcp_servers: [{ gamma: { command: "node" } }] });

    const servers = await mcp.servers(cwd);

    expect(servers.map((server) => server.id)).toEqual(["beta"]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('its "mcp_servers" is not an object');
  });

  it("不是对象的那一条连名字都不占（远层同名照旧生效），而数组算对象：占住名字却给不出服务器", async () => {
    const { mcp, cwd, fileOf } = await bench();

    await writeJson(fileOf("workspace"), {
      mcp_servers: { stringy: "node ./server.js", listy: [] },
    });
    await writeServers(fileOf("user"), {
      stringy: { command: "far-node" },
      listy: { command: "near-list" },
    });

    const servers = await mcp.servers(cwd);
    expect(servers.map((server) => [server.id, server.command])).toEqual([["stringy", "far-node"]]);

    const entries = await mcp.entries(cwd);
    expect(entries.map((entry) => [entry.server.id, entry.layer])).toEqual([
      ["listy", "workspace"],
      ["stringy", "user"],
    ]);
  });
});

describe("McpConfig 写回一层", () => {
  it("写一条只动这一条：文件里别的键、这条上这一版不认识的键都留着，传输方式落成标准键 type", async () => {
    const { mcp, cwd, fileOf } = await bench();
    const file = fileOf("workspaceAiZen");
    await writeJson(file, {
      otherKey: 1,
      mcp_servers: {
        keep: { command: "keep-cmd" },
        mine: { command: "node", disabled: true, custom: 7 },
      },
    });

    expect(
      await mcp.save(cwd, "workspaceAiZen", {
        id: "mine",
        transport: "http",
        url: "https://new.example/mcp",
      }),
    ).toEqual({ ok: true, path: file });

    const onDisk = await readJson(file);
    expect(onDisk["otherKey"]).toBe(1);
    expect(onDisk["mcp_servers"]).toEqual({
      keep: { command: "keep-cmd" },

      mine: { command: "node", custom: 7, url: "https://new.example/mcp", type: "http" },
    });
  });

  it("写一份带 disabled 的定义：停用落成文件里那一格，不另开一格", async () => {
    const { mcp, cwd, fileOf } = await bench();
    const file = fileOf("user");
    await writeServers(file, { mine: { command: "node" } });

    expect(
      await mcp.save(cwd, "user", {
        id: "mine",
        transport: "stdio",
        command: "/bin/sh",
        disabled: true,
      }),
    ).toEqual({ ok: true, path: file });

    expect((await readJson(file))["mcp_servers"]).toEqual({
      mine: { command: "/bin/sh", type: "stdio", disabled: true },
    });
  });

  it("这一层里没有这个名字时删除交回 not-found，不报成功", async () => {
    const { mcp, cwd, fileOf } = await bench();
    const file = fileOf("workspaceAiZen");
    await writeServers(file, { keep: { command: "node" } });

    expect(await mcp.remove(cwd, "workspaceAiZen", "ghost")).toEqual({
      ok: false,
      reason: "not-found",
      path: file,
      message: `MCP configuration "${file}" has no server named "ghost"`,
    });

    expect((await readJson(file))["mcp_servers"]).toEqual({ keep: { command: "node" } });
  });

  it("不可写的那三层：写与删都交回 not-writable，且一个文件都不建", async () => {
    const { mcp, cwd, fileOf } = await bench();
    for (const layer of ["workspace", "workspaceAgents", "userAgents"] as const) {
      const file = fileOf(layer);
      const rejected = {
        ok: false,
        reason: "not-writable",
        path: file,
        message: `MCP configuration "${file}" is not written by the host, so it cannot be modified`,
      };
      expect(await mcp.save(cwd, layer, { id: "x", transport: "stdio", command: "node" })).toEqual(
        rejected,
      );
      expect(await mcp.remove(cwd, layer, "x")).toEqual(rejected);
      expect(await exists(file)).toBe(false);
    }
  });

  it("这一层的文件解不开时不覆盖：交回 unreadable，盘上那份一个字节都不动", async () => {
    const { mcp, cwd, fileOf } = await bench();
    const file = fileOf("workspaceAiZen");
    await mkdir(`${file.slice(0, file.lastIndexOf("/"))}`, { recursive: true });
    const original = '{ "mcp_servers": { "half": { "command": "no';
    await writeFile(file, original, "utf-8");

    const saved = await mcp.save(cwd, "workspaceAiZen", {
      id: "mine",
      transport: "stdio",
      command: "node",
    });
    expect(saved.ok).toBe(false);
    if (saved.ok) throw new Error("读不出来的那份文件不该写进去");
    expect(saved.reason).toBe("unreadable");
    expect(saved.path).toBe(file);

    expect(saved.message.startsWith(`Could not parse MCP configuration "${file}": `)).toBe(true);
    expect(await readFile(file, "utf-8")).toBe(original);
  });

  it("文件里的 mcp_servers 不是对象时同样不覆盖：交回 unreadable，句子说清是哪一格不对", async () => {
    const { mcp, cwd, fileOf } = await bench();
    const file = fileOf("user");
    await writeJson(file, { mcp_servers: [] });

    expect(
      await mcp.save(cwd, "user", { id: "mine", transport: "stdio", command: "node" }),
    ).toEqual({
      ok: false,
      reason: "unreadable",
      path: file,
      message: `Could not read MCP configuration "${file}": the mcp_servers field is not an object`,
    });
    expect((await readJson(file))["mcp_servers"]).toEqual([]);
  });
});

describe("mcp.json 旧键迁移", () => {
  it("旧顶层 mcpServers 读得出、写回 mcp_servers，别的键保留", async () => {
    const { mcp, cwd, fileOf } = await bench();
    const userFile = fileOf("user");
    await writeJson(userFile, {
      mcpServers: {
        legacy: { command: "node", args: ["legacy-server.js"], description: "旧配置" },
      },
      otherKey: 1,
    });

    const servers = await mcp.servers(cwd);
    expect(servers).toEqual([
      {
        id: "legacy",
        transport: "stdio",
        command: "node",
        args: ["legacy-server.js"],
        description: "旧配置",
      },
    ]);

    const onDisk = await readJson(userFile);
    expect(onDisk["mcp_servers"]).toEqual({
      legacy: { command: "node", args: ["legacy-server.js"], description: "旧配置" },
    });
    expect(onDisk).not.toHaveProperty("mcpServers");
    expect(onDisk["otherKey"]).toBe(1);
  });

  it("工作区层 .mcp.json 的旧键同样迁移", async () => {
    const { mcp, cwd, fileOf } = await bench();
    const workspaceFile = fileOf("workspace");
    await writeJson(workspaceFile, { mcpServers: { local: { command: "node" } } });

    const entries = await mcp.entries(cwd);
    expect(entries.map((entry) => entry.server.id)).toEqual(["local"]);
    const onDisk = await readJson(workspaceFile);
    expect(onDisk["mcp_servers"]).toEqual({ local: { command: "node" } });
    expect(onDisk).not.toHaveProperty("mcpServers");
  });
});
