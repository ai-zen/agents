import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { pathsFor } from "../app/paths.js";
import type { Paths } from "../app/App.js";
import * as hostFile from "../server/HostFile.js";
import { ensureHost } from "./ensureHost.js";
import { isProcessAlive, readHostFile, type HostFileInfo } from "./index.js";

const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

const launched: { readonly dir: string; readonly paths: Paths; readonly pid: number }[] = [];

afterEach(async () => {
  for (const one of launched.splice(0)) {
    await stopHost(one.pid);
    await rm(one.dir, { recursive: true, force: true });
  }
});

async function waitFor(probe: () => boolean, what: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等「${what}」超时（${String(timeoutMs)}ms）`);
}

async function stopHost(pid: number): Promise<void> {
  if (!isProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  try {
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 收尾退出`, 10_000);
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 被 SIGKILL 收掉`, 10_000);
  }
}

describe("server-client 出口上的发现文件那三格", () => {
  it("读得出真宿主写下的那一份：五格逐格，探活为真", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-server-client-file-"));
    const paths = pathsFor(dir);
    const at = await ensureHost(paths, { entry: HOST_ENTRY });
    launched.push({ dir, paths, pid: at.info.pid });

    const info = readHostFile(paths.hostFile) as HostFileInfo;
    expect(info).toBeDefined();

    expect(Object.keys(info).sort()).toEqual(["dataRoot", "pid", "startedAt", "url", "version"]);
    expect(info.pid).toBe(at.info.pid);
    expect(info.url).toBe(at.info.url);
    expect(info.version).toBe(at.info.version);
    expect(info.dataRoot).toBe(dir);
    expect(info.startedAt).toBe(at.info.startedAt);

    expect(isProcessAlive(info.pid)).toBe(true);
    expect(isProcessAlive(at.info.pid)).toBe(true);
  }, 30_000);

  it("转出来的就是 HostFile.ts 那一份：不是副本", () => {
    expect(readHostFile).toBe(hostFile.readHostFile);
    expect(isProcessAlive).toBe(hostFile.isProcessAlive);

    expect(readHostFile(join(tmpdir(), "agents-no-such-host-file.json"))).toBeUndefined();
  });
});
