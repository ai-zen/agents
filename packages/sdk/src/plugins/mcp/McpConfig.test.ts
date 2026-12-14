/**
 * 配置面：五层 `mcp.json` 怎么合成一份清单、谁赢、写坏的那一份怎么处置、写回动哪一格。
 *
 * 为什么值得钉住：这一域的所有下游（连接、清单、工具、任务桥）都从这一份清单出发，而它读的是
 * 五份人手改的文件。写错任何一格，表现都是「界面上少了几台服务器」或者「改了一条服务器没生效」——
 * 两种都不报错，也都在下一个动作里表现成别的问题。
 *
 * 五层的名字与次序按 `records.ts` 的 `MCP_LAYERS` 来（项目根 `.mcp.json` → 项目 `.ai-zen/mcp.json`
 * → 项目 `.agents/mcp.json` → 数据根 `mcp.json` → 用户主目录 `~/.agents/mcp.json`），路径用
 * `discover.ts` 的 `mcpFilePath` 拼 —— 与被测的那一段同一个函数，用例里不另写一张表。
 */
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import type { Paths } from "../../app/App.js";
import { MCP_LAYERS, type McpLayer, type McpServer } from "./records.js";
import { mcpFilePath } from "./discover.js";
import { McpConfig } from "./McpConfig.js";
import { pathsUnder, readJson, tempDir, writeJson, writeServers } from "../../test-support/mcp.js";

/** 用例各开一个临时目录；`afterEach` 一个个删掉（不删的话每跑一次就在 /tmp 留几份配置） */
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface Bench {
  readonly cwd: string;
  readonly paths: Paths;
  readonly mcp: McpConfig;
  /** 某一层的文件路径：与 `McpConfig` 用的是同一个函数 */
  fileOf(layer: McpLayer): string;
}

/** 一份台面。这一域不需要 `App`：`McpConfig` 只吃 `paths` 一格 */
async function bench(): Promise<Bench> {
  const root = await tempDir("agents-mcp-config-");
  roots.push(root);
  const cwd = `${root}/project`;
  const paths = pathsUnder(root);
  return {
    cwd,
    paths,
    mcp: new McpConfig({ paths }),
    fileOf: (layer) => mcpFilePath(layer, cwd, paths),
  };
}

/**
 * 截一段 stderr：坏文件在清单上的表现只是「少了几条」，那一句 `[mcp] ...` 是它唯一的去处 ——
 * 断言它才是断言「处置方式」：只看清单少了几条，分不出「文件坏了」与「文件里本来就没写」。
 */
function captureStderr(): { lines: string[]; restore(): void } {
  const lines: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  return {
    lines,
    restore: () => {
      process.stderr.write = original;
    },
  };
}

/** 盘上那份文件在不在：写回被拒时「一个字节都没写」要看到底有没有这份文件 */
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

    // 停用不是删除：可连的那一份里没有它
    expect(await mcp.servers(cwd)).toEqual([]);

    // 带层归属的那一份里它在，且停在近层 —— 重新启用要改的是这一层的文件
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
      // 别名里的值不是那三个词时不作数，退回按 command 推
      ["wrongAlias", "stdio"],
    ]);

    // 推不出来的那一条：不给它填一个最像的值，只留它写着的几格
    const entries = await mcp.entries(cwd);
    expect(entries.map((entry) => entry.server.id)).toContain("nothing");
    expect(entries.find((entry) => entry.server.id === "nothing")?.server).toEqual({
      id: "nothing",
      description: "只有一句说明，没有可推的东西",
    });
  });

  it("文件里 JSON 解不开的那一层当空层并记一句，其余各层照常合并", async () => {
    const { mcp, cwd, fileOf } = await bench();
    await writeServers(fileOf("workspace"), { alpha: { command: "node" } });
    const userFile = fileOf("user");
    await mkdir(`${userFile.slice(0, userFile.lastIndexOf("/"))}`, { recursive: true });
    await writeFile(userFile, '{ "mcpServers": {', "utf-8");

    const captured = captureStderr();
    let servers: readonly McpServer[];
    try {
      servers = await mcp.servers(cwd);
    } finally {
      captured.restore();
    }

    expect(servers.map((server) => server.id)).toEqual(["alpha"]);
    expect(captured.lines).toHaveLength(1);
    expect(captured.lines[0]).toContain("[mcp] ");
    expect(captured.lines[0]).toContain(`Cannot parse "${userFile}"`);
    expect(captured.lines[0]).toContain("this layer contributes nothing");
  });

  it("mcpServers 不是对象的那一层当空层并记一句，不把整份清单拖坏", async () => {
    const { mcp, cwd, fileOf } = await bench();
    await writeServers(fileOf("workspaceAiZen"), { beta: { command: "node" } });
    const agentsFile = fileOf("workspaceAgents");
    await writeJson(agentsFile, { mcpServers: [{ gamma: { command: "node" } }] });

    const captured = captureStderr();
    let servers: readonly McpServer[];
    try {
      servers = await mcp.servers(cwd);
    } finally {
      captured.restore();
    }

    expect(servers.map((server) => server.id)).toEqual(["beta"]);
    expect(captured.lines).toHaveLength(1);
    expect(captured.lines[0]).toContain('its "mcpServers" is not an object');
  });

  it("不是对象的那一条连名字都不占（远层同名照旧生效），而数组算对象：占住名字却给不出服务器", async () => {
    const { mcp, cwd, fileOf } = await bench();
    // `stringy` 这一层给的是一个字符串：这一层等于没说过它，远层那份照旧生效
    // `listy` 这一层给的是数组：算对象，占住名字，但推不出传输方式，于是它连不上、远层也上不来
    await writeJson(fileOf("workspace"), {
      mcpServers: { stringy: "node ./server.js", listy: [] },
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
      mcpServers: {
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
    expect(onDisk["mcpServers"]).toEqual({
      // 这一层里别的那一条一个字节没动
      keep: { command: "keep-cmd" },
      // 这一条：新给的 url 与标准键 type 进来了，文件里原有的 command / custom 留着；
      // 不带 `disabled` 写一份正是「启用它」—— 那一格从文件里消失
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

    expect((await readJson(file))["mcpServers"]).toEqual({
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
      message: `MCP 配置「${file}」里没有名为「ghost」的服务器`,
    });
    // 报失败的那一次不许动盘上的东西
    expect((await readJson(file))["mcpServers"]).toEqual({ keep: { command: "node" } });
  });

  it("不可写的那三层：写与删都交回 not-writable，且一个文件都不建", async () => {
    const { mcp, cwd, fileOf } = await bench();
    for (const layer of ["workspace", "workspaceAgents", "userAgents"] as const) {
      const file = fileOf(layer);
      const rejected = {
        ok: false,
        reason: "not-writable",
        path: file,
        message: `MCP 配置「${file}」不由宿主写入`,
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
    const original = '{ "mcpServers": { "half": { "command": "no';
    await writeFile(file, original, "utf-8");

    const saved = await mcp.save(cwd, "workspaceAiZen", {
      id: "mine",
      transport: "stdio",
      command: "node",
    });
    expect(saved.ok).toBe(false);
    if (saved.ok) throw new Error("读不出来的那一份不该写进去");
    expect(saved.reason).toBe("unreadable");
    expect(saved.path).toBe(file);
    // 覆盖一份读不出来的文件等于把人的配置换成宿主自己造的这一份，所以句子要说清是这份文件
    expect(saved.message.startsWith(`解不开 MCP 配置「${file}」：`)).toBe(true);
    expect(await readFile(file, "utf-8")).toBe(original);
  });

  it("文件里的 mcpServers 不是对象时同样不覆盖：交回 unreadable，句子说清是哪一格不对", async () => {
    const { mcp, cwd, fileOf } = await bench();
    const file = fileOf("user");
    await writeJson(file, { mcpServers: [] });

    expect(
      await mcp.save(cwd, "user", { id: "mine", transport: "stdio", command: "node" }),
    ).toEqual({
      ok: false,
      reason: "unreadable",
      path: file,
      message: `读不出 MCP 配置「${file}」：它的 mcpServers 不是一个对象`,
    });
    expect((await readJson(file))["mcpServers"]).toEqual([]);
  });
});
