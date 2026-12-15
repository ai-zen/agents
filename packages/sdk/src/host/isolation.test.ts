/**
 * 隔离：把一份**旧版形状的数据根**摆在那儿，起一台真宿主 + 一条真客户端，新版一个都不读。
 *
 * 这一条钉的是「隔离」这件事本身（`host/paths.ts` 的文件头）：`AI_ZEN_DIR` 两个版本同名同义，所以
 * 用户手里那个目录里躺着的是旧版的 `ai-zen.db` / `run/{host,token,next-version}` / `config.json` /
 * `agents/` / `sub-agents/` / `mcp.json` / `cli/` / `logs/`。新版把落点整体下移一层到 `<数据根>/v2/`，
 * 于是那些文件在新版眼里**不存在**：不读、不迁、不认。
 *
 * 六件事逐条断：
 *
 * 1. **旧 `run/host.json` 里那台「宿主」不被当成「这台机器上有人在服务」** —— 那一格里写的 pid 是活的
 *    （就是本用例进程自己），照「读发现文件 + 探活」的口径会得出「已经有一台在跑，什么都不用做」，
 *    于是这一趟一台宿主都不会起。判据是：新宿主起来了、pid 不是本进程、地址不是旧版那个。
 * 2. **旧 `run/next-version.json` 那一格 pin 不被读**：它写着 `9.9.9-legacy`，读了就会去拉那一版。
 * 3. **旧 `config.json` 里的模型不被认成自己的**：`config.get` 交回来的整份文档里没有那个端点、没有那台
 *    模型，而且它是这一代写的那一份（`"version": 2`）。
 * 4. **旧 `ai-zen.db` 不被打开**：那里面有一条会话，新宿主起完之后 `session.list` 里没有它，而
 *    `<数据根>/v2/ai-zen.db` 是这一趟新建的。
 * 5. **新版把自己的那几份写在 `v2/` 下**：发现文件、令牌、配置、库、`agents/` 与 `sub-agents/` 里播下的
 *    出厂那两条、`mcp.json`、`logs/`。
 * 6. **旧文件一个字节没动**：逐个比内容摘要与 mtime，而且数据根第一层除了 `v2/` 没有多出任何东西。
 *
 * 收尾与 `ensureHost.test.ts` 同一手：pid 从`发现文件`读、SIGTERM 之后轮询到真的没了，再删临时目录。
 */
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { localToken } from "../credential/local.js";
import { isProcessAlive } from "../server/HostFile.js";
import { connectHost } from "./../server-client/hostClient.js";
import { ensureHost, type HostAt } from "../server-client/ensureHost.js";
import { pathsFor, type HostPaths } from "./paths.js";

/** 真宿主那一份入口（`pnpm -r build` 之后才有）：与 `ensureHost.test.ts` 同一个定位手法 */
const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

/** 这一条用例起过的那一台与那一份目录：`afterEach` 逐个收掉 */
const launched: { readonly dir: string; readonly at: HostAt }[] = [];

afterEach(async () => {
  for (const one of launched.splice(0)) {
    await stopHost(one.at.info.pid);
    await rm(one.dir, { recursive: true, force: true });
  }
});

/** 旧版那一层里那些文件的相对路径（`paths.ts` 文件头那段列举的原文） */
const LEGACY_FILES = [
  "ai-zen.db",
  "run/host.json",
  "run/token",
  "run/next-version.json",
  "config.json",
  "agents/default.json",
  "sub-agents/legacy-sub.json",
  "mcp.json",
  "cli/last-session.json",
  "cli/last-workspace.json",
  "cli/connection.json",
  "cli/preferences.json",
  "logs/acp-spawn.log",
] as const;

/** 旧版那一层的形状：旧名、旧形状（`config.json` 与定义都没有 `"version": 2` 那一格） */
async function writeLegacyDataRoot(dir: string): Promise<void> {
  const files: Record<string, string> = {
    // 一份旧库的占位：新版不看它，这一条用例比的是「它一个字节都没变」
    "ai-zen.db": "这不是新版要打开的那一份库（旧版第一层的 ai-zen.db）\n",
    // 旧发现文件：pid 指着**活的**本进程、地址是个死端口 —— 照那一格读会得出「已经有一台在服务」
    "run/host.json": `${JSON.stringify(
      {
        pid: process.pid,
        host: "127.0.0.1",
        port: 9,
        url: "ws://127.0.0.1:9",
        version: "0.0.1-legacy",
        local: true,
        startedAt: "2026-01-01T00:00:00.000Z",
        dataRoot: dir,
      },
      null,
      2,
    )}\n`,
    "run/token": "legacy-token\n",
    // 旧 pin：读了这一格就会去拉那一版（`ensureHost` 的 `launchPlan`）
    "run/next-version.json": `${JSON.stringify(
      { version: "9.9.9-legacy", requestedAt: "2026-01-01T00:00:00.000Z" },
      null,
      2,
    )}\n`,
    // 旧配置：那一台模型只写在旧版这一份里（新版读的一份由它自己播）
    "config.json": `${JSON.stringify(
      {
        language: "zh",
        endpoints: [
          {
            id: "legacy-endpoint",
            name: "Legacy endpoint",
            apiKey: "legacy-key",
            baseUrl: "http://127.0.0.1:9/v1",
            description: "",
          },
        ],
        models: [
          {
            id: "legacy-model",
            name: "Legacy model",
            endpointId: "legacy-endpoint",
            modelName: "legacy-model",
            family: "chat-completions",
          },
        ],
        defaultModel: "legacy-model",
      },
      null,
      2,
    )}\n`,
    "agents/default.json": `${JSON.stringify(
      {
        id: "default",
        name: "旧版那一条默认助手",
        messages: [{ role: "system", content: "旧版的提示词" }],
        permissions: { tools: { allow: ["*"] } },
      },
      null,
      2,
    )}\n`,
    "sub-agents/legacy-sub.json": `${JSON.stringify(
      {
        id: "legacy-sub",
        name: "旧版那一条子代理",
        messages: [{ role: "system", content: "旧版的子代理提示词" }],
        function: { name: "legacy_sub", description: "旧版那一把", parameters: {} },
      },
      null,
      2,
    )}\n`,
    "mcp.json": `${JSON.stringify(
      { mcpServers: { "legacy-server": { command: "echo", args: ["legacy"] } } },
      null,
      2,
    )}\n`,
    "cli/last-session.json": `${JSON.stringify({ local: "旧版的会话 id" }, null, 2)}\n`,
    "cli/last-workspace.json": `${JSON.stringify({ local: "旧版的项目 id" }, null, 2)}\n`,
    "cli/connection.json": `${JSON.stringify({ mode: "local" }, null, 2)}\n`,
    "cli/preferences.json": `${JSON.stringify({ language: "zh" }, null, 2)}\n`,
    "logs/acp-spawn.log": "2026-01-01T00:00:00.000Z spawned a legacy host\r\n",
  };

  for (const file of LEGACY_FILES) {
    const path = join(dir, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, files[file], "utf-8");
  }
}

/** 一份文件此刻的样子：内容摘要 + 字节数 + mtime（「一个字节没动」就是这三格都没动） */
interface Snapshot {
  readonly digest: string;
  readonly size: number;
  readonly mtimeMs: number;
}

async function snapshotOf(dir: string): Promise<Record<string, Snapshot>> {
  const taken: Record<string, Snapshot> = {};
  for (const file of LEGACY_FILES) {
    const path = join(dir, file);
    const bytes = await readFile(path);
    const info = await stat(path);
    taken[file] = {
      digest: createHash("sha256").update(bytes).digest("hex"),
      size: info.size,
      mtimeMs: info.mtimeMs,
    };
  }
  return taken;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe("隔离：旧版数据根里那些文件，新版一个都不读", () => {
  it("起一台真宿主 + 一条真客户端：旧的那几份不读、新版写在 v2/ 下、旧文件一个字节没动", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-isolation-"));
    const paths: HostPaths = pathsFor(dir);
    await writeLegacyDataRoot(dir);
    const before = await snapshotOf(dir);

    const at = await ensureHost(paths, { entry: HOST_ENTRY });
    launched.push({ dir, at });

    // ① 旧 `run/host.json` 里那个活的 pid 没被当成「这台机器上有人在服务」
    expect(at.info.pid).not.toBe(process.pid);
    expect(at.info.url).not.toBe("ws://127.0.0.1:9");
    expect(at.spawned).toBeDefined();

    // ⑤ 新版把自己的那几份写在 `v2/` 下
    expect(await exists(paths.hostFile)).toBe(true);
    expect(paths.hostFile.startsWith(join(dir, "v2"))).toBe(true);
    expect(await exists(paths.tokenFile)).toBe(true);
    expect(localToken(paths.tokenFile)).not.toBe("legacy-token");
    expect(await exists(paths.configFile)).toBe(true);
    expect(await exists(paths.databaseFile)).toBe(true);
    // 出厂那两条定义：主 Agent 与默认子代理都在 `v2/` 下播下来了（旧版那两条躺在第一层，不算）
    expect(await readdir(paths.agentsDir)).toContain("default.json");
    expect(await readdir(paths.subAgentsDir)).toContain("sub-agent-default.json");
    expect(await exists(join(paths.generationDir, "mcp.json"))).toBe(true);
    expect(await exists(paths.logs)).toBe(true);

    // ③④ 新版自己那一份配置与那一张会话表：都不是旧版的
    //
    // 配置读盘上那一份（`v2/config.json`）：旧版写在第一层的那个 `config.json` 与它无关
    const written = (await readFile(paths.configFile, "utf-8")) as string;
    expect(written).not.toContain("legacy-model");
    expect(written).not.toContain("legacy-endpoint");
    expect((JSON.parse(written) as { version?: unknown }).version).toBe(2);

    const connection = await connectHost(at.info.url, { token: localToken(paths.tokenFile) });
    try {
      const sessions = (await connection.query("session.list", {})) as {
        sessions: { id: string }[];
      };
      // 旧 `ai-zen.db` 里那一条不在：新库是这一趟新建的
      expect(sessions.sessions).toEqual([]);
    } finally {
      await connection.close();
    }

    // ② 旧 pin 没被读：那一版起了就得靠拉包，而这一趟起的是本地这一份
    expect(at.info.version).not.toBe("9.9.9-legacy");

    // ⑥ 旧文件一个字节没动（内容、字节数、mtime 三格都没动）
    expect(await snapshotOf(dir)).toEqual(before);

    // 而且数据根第一层除了 `v2/` 没有多出任何东西
    const firstLayer = (await readdir(dir)).sort();
    const legacyFirstLayer = [...new Set(LEGACY_FILES.map((file) => file.split("/")[0]!))];
    expect(firstLayer).toEqual([...legacyFirstLayer, "v2"].sort());
  }, 60_000);
});

/** 收掉一台宿主：SIGTERM 之后轮询到它真的没了，十秒还不走就 SIGKILL 再等（同 `ensureHost.test.ts`） */
async function stopHost(pid: number): Promise<void> {
  if (!isProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  try {
    await waitFor(() => !isProcessAlive(pid), 10_000);
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 就在这一下之前退了
    }
    await waitFor(() => !isProcessAlive(pid), 10_000);
  }
}

async function waitFor(probe: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等宿主收尾超时（${String(timeoutMs)}ms）`);
}
