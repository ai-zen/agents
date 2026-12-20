import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { localToken } from "../modules/credential/local.js";
import { isProcessAlive } from "../server/HostFile.js";
import { connectHost } from "./../server-client/hostClient.js";
import { ensureHost, type HostAt } from "../server-client/ensureHost.js";
import { pathsFor, type HostPaths } from "./paths.js";

const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

const launched: { readonly dir: string; readonly at: HostAt }[] = [];

afterEach(async () => {
  for (const one of launched.splice(0)) {
    await stopHost(one.at.info.pid);
    await rm(one.dir, { recursive: true, force: true });
  }
});

const LEGACY_FILES = [
  "ai-zen.db",
  "run/host.json",
  "run/token",
  "run/next-version.json",
  "config.json",
  "agents/default.json",
  "mcp.json",
  "cli/last-session.json",
  "cli/last-workspace.json",
  "cli/connection.json",
  "cli/preferences.json",
  "logs/acp-spawn.log",
] as const;

async function writeLegacyDataRoot(dir: string): Promise<void> {
  const files: Record<string, string> = {

    "ai-zen.db": "这不是新版要打开的那一份库（旧版第一层的 ai-zen.db）\n",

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

    "run/next-version.json": `${JSON.stringify(
      { version: "9.9.9-legacy", requestedAt: "2026-01-01T00:00:00.000Z" },
      null,
      2,
    )}\n`,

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

    expect(at.info.pid).not.toBe(process.pid);
    expect(at.info.url).not.toBe("ws://127.0.0.1:9");
    expect(at.spawned).toBeDefined();

    expect(await exists(paths.hostFile)).toBe(true);
    expect(paths.hostFile.startsWith(join(dir, "v2"))).toBe(true);
    expect(await exists(paths.tokenFile)).toBe(true);
    expect(localToken(paths.tokenFile)).not.toBe("legacy-token");
    expect(await exists(paths.databaseFile)).toBe(true);

    expect(await readdir(paths.agentsDir)).toContain("default.json");
    expect(await exists(join(paths.generationDir, "mcp.json"))).toBe(true);
    expect(await exists(paths.logs)).toBe(true);

    expect(await exists(join(paths.generationDir, "config.json"))).toBe(false);

    const connection = await connectHost(at.info.url, { token: localToken(paths.tokenFile) });
    try {
      const sessions = (await connection.query("session.list", {})) as {
        sessions: { id: string }[];
      };

      expect(sessions.sessions).toEqual([]);
    } finally {
      await connection.close();
    }

    expect(at.info.version).not.toBe("9.9.9-legacy");

    expect(await snapshotOf(dir)).toEqual(before);

    const firstLayer = (await readdir(dir)).sort();
    const legacyFirstLayer = [...new Set(LEGACY_FILES.map((file) => file.split("/")[0]!))];
    expect(firstLayer).toEqual([...legacyFirstLayer, "v2"].sort());
  }, 60_000);
});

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
