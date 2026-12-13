/**
 * `@ai-zen/agents-sdk/server-client` 这条子路径上放出来的「读发现文件」那几个名字。
 *
 * 客户端最早做的一件事是读一眼「这台机器上谁在服务」；为了这一眼去引 `@ai-zen/agents-sdk/server`，
 * 等于把宿主那一整套（`@trpc/server` + `ws`）拖进客户端的产物。所以这三个名字在这条子路径上也有一份，
 * 而实现仍只有一处（`../server/HostFile.ts`）—— 这一份用例钉两件事：**读得出真宿主写下的那一份**，
 * 以及**转出来的就是那一份**（同一个函数对象，不是副本；副本迟早只改一边）。
 *
 * 宿主是真的（`packages/host/dist/cli.js` 起在临时数据根上，端口 0），发现文件由它自己写。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { pathsFor, type HostPaths } from "../host/paths.js";
import * as hostFile from "../server/HostFile.js";
import { ensureHost } from "./ensureHost.js";
import { isProcessAlive, readHostFile, type HostFileInfo } from "./index.js";

/** 真宿主那一份入口（`packages/host/package.json` 的 `exports["."]` 指的也是它） */
const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

/** 这一份用例起过的每一台：`afterEach` 逐个收掉进程与临时目录 */
const launched: { readonly dir: string; readonly paths: HostPaths; readonly pid: number }[] = [];

afterEach(async () => {
  for (const one of launched.splice(0)) {
    await stopHost(one.pid);
    await rm(one.dir, { recursive: true, force: true });
  }
});

/** 轮询到 `probe` 为真；到上界就抛，绝不空等一个固定时长 */
async function waitFor(probe: () => boolean, what: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等「${what}」超时（${String(timeoutMs)}ms）`);
}

/** 收掉一台宿主：先 SIGTERM（它自己会关库、清发现文件），轮询到进程真的没了；十秒还不走就 SIGKILL 再等 */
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
    } catch {
      // 就在这一下之前退了
    }
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 被 SIGKILL 收掉`, 10_000);
  }
}

describe("server-client 出口上的发现文件那三格", () => {
  it("读得出真宿主写下的那一份：五格逐格，探活为真", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agents-server-client-file-"));
    const paths = pathsFor(dir);
    const at = await ensureHost(paths, { entry: HOST_ENTRY });
    launched.push({ dir, paths, pid: at.info.pid });

    // 从这条子路径读：写文件的是上面那一台真宿主
    const info = readHostFile(paths.hostFile) as HostFileInfo;
    expect(info).toBeDefined();
    // 五格逐格：多一格少一格都要红（形状是宿主与客户端之间那一份契约）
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
    // 同一个函数对象：两处各写一份的话，五格迟早只改一边，读到的那一侧按旧形状判「没有谁在服务」
    expect(readHostFile).toBe(hostFile.readHostFile);
    expect(isProcessAlive).toBe(hostFile.isProcessAlive);
    // 文件不在就是「没有谁在服务」，不是抛
    expect(readHostFile(join(tmpdir(), "agents-no-such-host-file.json"))).toBeUndefined();
  });
});
