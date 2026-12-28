import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { pathsFor } from "../app/paths.js";
import { localHostOf } from "./localHost.js";

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  }
});

async function rootWithHost(
  pid: number,
  hostFile: boolean,
): Promise<{ readonly root: string; readonly paths: ReturnType<typeof pathsFor> }> {
  const root = await mkdtemp(join(tmpdir(), "agents-local-host-"));
  roots.push(root);
  const paths = pathsFor(root);
  if (hostFile) {
    await mkdir(dirname(paths.hostFile), { recursive: true });
    await writeFile(
      paths.hostFile,
      JSON.stringify({
        pid,
        url: "ws://127.0.0.1:9",
        version: "2.0.0",
        dataRoot: root,
        started_at: "2026-01-01T00:00:00.000Z",
      }),
      "utf-8",
    );
  }
  return { root, paths };
}

describe("localHostOf：发现文件 + 存活 + 本机令牌的唯一判定", () => {
  it("没有发现文件 → missing", async () => {
    const { paths } = await rootWithHost(process.pid, false);
    expect(localHostOf(paths)).toEqual({ ok: false, problem: "missing" });
  });

  it("发现文件里的进程已不在 → dead，带着那一份信息", async () => {
    const { paths } = await rootWithHost(999_999_991, true);
    const found = localHostOf(paths);
    expect(found.ok).toBe(false);
    if (found.ok || found.problem !== "dead") throw new Error("expected dead");
    expect(found.info.pid).toBe(999_999_991);
  });

  it("宿主活着但没有令牌 → no-token；写进令牌后 → ok，且 givenToken 优先", async () => {
    const { paths } = await rootWithHost(process.pid, true);
    expect(localHostOf(paths)).toEqual({
      ok: false,
      problem: "no-token",
      info: expect.objectContaining({ pid: process.pid }),
    });

    await mkdir(dirname(paths.tokenFile), { recursive: true });
    await writeFile(paths.tokenFile, "local-token\n", "utf-8");
    expect(localHostOf(paths)).toEqual({
      ok: true,
      info: expect.objectContaining({ pid: process.pid, url: "ws://127.0.0.1:9" }),
      token: "local-token",
    });
    expect(localHostOf(paths, "given-token")).toMatchObject({ ok: true, token: "given-token" });
  });
});
