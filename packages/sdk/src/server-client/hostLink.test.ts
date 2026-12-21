import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { pathsFor } from "../app/paths.js";
import type { Paths } from "../app/App.js";
import { isProcessAlive, readHostFile, type HostFileInfo } from "../server/HostFile.js";
import { ensureHost } from "./ensureHost.js";
import { HostGoneError } from "./failures.js";
import { linkHost, type HostLink } from "./hostLink.js";
import { bedClock, until } from "../../test/bed.js";

const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

const SHORT_GONE_AFTER_MS = 300;

const SAME_ADDRESS_GONE_AFTER_MS = 620;

const REVIVE_AFTER_MS = 300;

const opened: {
  readonly dir: string;
  readonly paths: Paths;
  links: HostLink[];
  pids: number[];
}[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    for (const link of one.links) await link.close();
    for (const pid of one.pids) await stopHost(pid);

    await stopStrays(one.dir);
    await rm(one.dir, { recursive: true, force: true });
  }
});

async function scaffold(): Promise<{
  dir: string;
  paths: Paths;
  one: { dir: string; paths: Paths; links: HostLink[]; pids: number[] };
}> {
  const dir = await mkdtemp(join(tmpdir(), "agents-host-link-"));
  const paths = pathsFor(dir);
  const one = { dir, paths, links: [] as HostLink[], pids: [] as number[] };
  opened.push(one);
  return { dir, paths, one };
}

async function waitFor<T>(
  probe: () => T | undefined,
  what: string,
  timeoutMs: number,
): Promise<NonNullable<T>> {
  const deadline = bedClock.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== undefined && value !== null) return value;
    if (bedClock.now() >= deadline) {
      throw new Error(`等「${what}」超时（${String(timeoutMs)}ms）`);
    }
    await bedClock.wait(50);
  }
}

async function stopHost(pid: number): Promise<void> {
  if (!isProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  try {
    await waitFor(
      () => (!isProcessAlive(pid) ? true : undefined),
      `宿主 ${String(pid)} 收尾退出`,
      10_000,
    );
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
    await waitFor(
      () => (!isProcessAlive(pid) ? true : undefined),
      `宿主 ${String(pid)} 被 SIGKILL 收掉`,
      10_000,
    );
  }
}

async function stopStrays(dir: string): Promise<void> {
  let listed: string;
  try {
    listed = execFileSync("pgrep", ["-f", "--", `--ai-zen-dir ${dir}`], { encoding: "utf8" });
  } catch {
    return;
  }
  const pids = listed
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
  for (const pid of pids) await stopHost(pid);
}

function startOn(paths: Paths, port: number): ChildProcess {
  const child = spawn(
    process.execPath,
    [HOST_ENTRY, "app", "--ai-zen-dir", paths.dataRoot, "--port", String(port)],

    { stdio: "ignore" },
  );

  child.unref();
  return child;
}

async function withArgv1<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const original = process.argv[1];
  const argv = process.argv as unknown as (string | undefined)[];
  argv[1] = value;
  try {
    return await run();
  } finally {
    argv[1] = original;
  }
}

describe("linkHost：判死、接回来、此刻那一台", () => {
  it("宿主被杀、换上了另一台：onGone 与 onReconnected 各一次，current() 跟着换地址", async () => {
    const { dir, paths, one } = await scaffold();

    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);

    await withArgv1(HOST_ENTRY, async () => {
      const lines: string[] = [];
      const gone: HostGoneError[] = [];
      const swapped: HostFileInfo[] = [];

      const link = await linkHost(paths, {
        log: (line) => lines.push(line),
        goneAfterMs: SHORT_GONE_AFTER_MS,
      });
      one.links.push(link);
      link.onGone((cause) => gone.push(cause));
      link.onReconnected((info) => swapped.push(info));

      expect(lines.some((line) => line.startsWith("connected to "))).toBe(true);
      expect(link.current()).toEqual(readHostFile(paths.hostFile));

      process.kill(first.info.pid, "SIGKILL");
      const cause = await waitFor(() => gone.at(0), "判死那一下", 20_000);

      expect(gone).toHaveLength(1);
      expect(cause.url).toBe(first.info.url);
      expect(cause.waitedMs).toBe(SHORT_GONE_AFTER_MS);
      expect(lines.some((line) => line.includes("is gone") && line.includes(first.info.url))).toBe(
        true,
      );

      const next = await waitFor(() => swapped.at(0), "接回来那一台", 30_000);
      expect(swapped).toHaveLength(1);

      expect(next.pid).not.toBe(first.info.pid);
      expect(next.url).not.toBe(first.info.url);
      expect(next.dataRoot).toBe(dir);
      expect(readHostFile(paths.hostFile)).toEqual(next);
      expect(isProcessAlive(next.pid)).toBe(true);
      expect(link.version()).toBe(next.version);

      expect(lines.some((line) => line.startsWith("正在启动宿主："))).toBe(true);
      expect(lines.some((line) => line.includes(`reconnected to ${next.url}`))).toBe(true);

      expect(link.current()).toEqual(next);
      expect(link.current()?.url).toBe(next.url);

      await expect(link.query("host.initialize", undefined)).resolves.toHaveProperty(
        "protocolVersion",
        1,
      );
    });
  }, 60_000);

  it("同一个端口又起来一台：成对的另一支，接回来的仍是旧地址那一份", async () => {
    const { dir, paths, one } = await scaffold();
    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);
    const port = Number(new URL(first.info.url).port);

    await withArgv1(HOST_ENTRY, async () => {
      const lines: string[] = [];
      const gone: HostGoneError[] = [];
      const swapped: HostFileInfo[] = [];
      const link = await linkHost(paths, {
        log: (line) => lines.push(line),
        goneAfterMs: SAME_ADDRESS_GONE_AFTER_MS,
      });
      one.links.push(link);
      link.onGone((cause) => gone.push(cause));
      link.onReconnected((info) => swapped.push(info));
      expect(link.current()).toEqual(readHostFile(paths.hostFile));

      process.kill(first.info.pid, "SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, REVIVE_AFTER_MS));
      const revived = startOn(paths, port);

      const revivedInfo = await waitFor(
        () => {
          const found = readHostFile(paths.hostFile);
          return found !== undefined && found.pid !== first.info.pid && isProcessAlive(found.pid)
            ? found
            : undefined;
        },
        "旧端口上那一台写出发现文件",
        20_000,
      );
      revived.unref();
      one.pids.push(revivedInfo.pid);

      const cause = await waitFor(() => gone.at(0), "判死那一下", 20_000);
      expect(gone).toHaveLength(1);
      expect(cause.url).toBe(first.info.url);
      expect(cause.waitedMs).toBe(SAME_ADDRESS_GONE_AFTER_MS);

      const back = await waitFor(() => swapped.at(0), "接回来那一台", 30_000);
      expect(swapped).toHaveLength(1);
      expect(back.url).toBe(first.info.url);
      expect(back.pid).toBe(revivedInfo.pid);
      expect(back.pid).not.toBe(first.info.pid);

      expect(readHostFile(paths.hostFile)).toEqual(back);
      expect(isProcessAlive(back.pid)).toBe(true);
      expect(link.version()).toBe(back.version);

      expect(link.current()).toEqual(back);
      await expect(link.query("host.initialize", undefined)).resolves.toHaveProperty(
        "protocolVersion",
        1,
      );
    });
  }, 60_000);

  it("接不回：只有一行日志，不叫 onReconnected，current() 是 undefined", async () => {
    const { paths, one } = await scaffold();
    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);

    const lines: string[] = [];
    const gone: HostGoneError[] = [];
    const swapped: HostFileInfo[] = [];
    const link = await linkHost(paths, {
      log: (line) => lines.push(line),
      goneAfterMs: SHORT_GONE_AFTER_MS,
    });
    one.links.push(link);
    link.onGone((cause) => gone.push(cause));
    link.onReconnected((info) => swapped.push(info));

    expect(link.current()?.url).toBe(first.info.url);

    await withArgv1(undefined, async () => {
      process.kill(first.info.pid, "SIGKILL");
      const cause = await waitFor(() => gone.at(0), "判死那一下", 20_000);
      expect(cause.waitedMs).toBe(SHORT_GONE_AFTER_MS);

      const line = await waitFor(
        () => lines.find((one) => one.startsWith("cannot find or start a host under ")),
        "接不回那一行",
        20_000,
      );
      expect(line).toContain(paths.dataRoot);
      expect(line).toContain(first.info.url);
      expect(swapped).toHaveLength(0);

      expect(link.current()).toBeUndefined();

      await expect(link.query("host.initialize", undefined)).rejects.toBeInstanceOf(HostGoneError);
      expect(gone).toHaveLength(1);
    });
  }, 60_000);

  it("日志：这一层写的行不带前缀，前缀由调用方给它的去处自己补", async () => {
    const { paths, one } = await scaffold();
    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);

    const lines: string[] = [];
    const link = await linkHost(paths, { log: (line) => lines.push(line) });
    one.links.push(link);

    const connected = lines.find((line) => line.startsWith("connected to "));
    expect(connected).toContain(first.info.url);
    expect(lines.every((line) => line.startsWith("ai: "))).toBe(false);
  }, 30_000);

  it("注入的那一格钟一路走到每一条连接上：连着时一次都不读，断的那一刻读，换上的那一条也读", async () => {
    const { paths, one } = await scaffold();
    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);

    let reads = 0;
    const link = await linkHost(paths, {
      goneAfterMs: SHORT_GONE_AFTER_MS,
      now: () => {
        reads += 1;
        return Date.now();
      },
    });
    one.links.push(link);
    expect(reads).toBe(0);

    const swapped: HostFileInfo[] = [];
    link.onReconnected((info) => swapped.push(info));

    await withArgv1(HOST_ENTRY, async () => {
      process.kill(first.info.pid, "SIGKILL");
      await until(() => reads > 0, "连接断的那一刻读一次注入的钟", 20_000);

      const next = await waitFor(() => swapped.at(0), "接回来那一台", 30_000);
      one.pids.push(next.pid);
      process.kill(next.pid, "SIGKILL");
      await until(() => reads > 1, "换上的那条连接断的那一刻又读了一次", 20_000);
    });
    expect(reads).toBe(2);
  }, 60_000);
});
