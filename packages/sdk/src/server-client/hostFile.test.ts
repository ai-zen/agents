import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readHostFile } from "./hostFile.js";

const dirs: string[] = [];

function fileWith(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "aiz-hostfile-"));
  dirs.push(dir);
  const path = join(dir, "host.json");
  writeFileSync(path, text, "utf8");
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("readHostFile：一台在跑的宿主不会因为发现文件缺格就变成「没有宿主」", () => {
  it("写全的那一份：原样读出来", () => {
    const path = fileWith(
      JSON.stringify({
        pid: 4321,
        url: "ws://127.0.0.1:8790",
        version: "1.0.0",
        dataRoot: "/data",
        started_at: "2026-01-01T00:00:00.000Z",
      }),
    );

    expect(readHostFile(path)).toEqual({
      pid: 4321,
      url: "ws://127.0.0.1:8790",
      version: "1.0.0",
      dataRoot: "/data",
      started_at: "2026-01-01T00:00:00.000Z",
    });
  });

  it("缺了版本、数据根与起的那一刻：照样认得出这台宿主，缺的那几格是空的", () => {
    const path = fileWith(JSON.stringify({ pid: 4321, url: "ws://127.0.0.1:8790" }));

    expect(readHostFile(path)).toMatchObject({
      pid: 4321,
      url: "ws://127.0.0.1:8790",
      version: "unknown",
    });
  });

  it("连 pid 或地址都没有：这不是发现文件", () => {
    expect(readHostFile(fileWith(JSON.stringify({ pid: 4321 })))).toBeUndefined();
    expect(readHostFile(fileWith(JSON.stringify({ url: "ws://127.0.0.1:8790" })))).toBeUndefined();
  });

  it("不是 JSON 的文件：不是发现文件，也不抛", () => {
    expect(readHostFile(fileWith("这不是 JSON"))).toBeUndefined();
  });

  it("文件不在：不是发现文件，也不抛", () => {
    expect(readHostFile(join(tmpdir(), "aiz-no-such-host-file.json"))).toBeUndefined();
  });
});
