/**
 * `workspace.reload` 的回执里那一格「这一趟没刷到的别的项目」（账 5.20）。
 *
 * 两条判据都是「读的人会照着做的那一个决定」：这一趟刷了哪一个项目，别的项目就是没刷的那几个（它们的
 * `cwd` 与「有没有活物」都在那一格里）；只有一个项目时它是空数组 —— 空数组说的是「没有别的项目」，
 * 不是「这一格没算出来」。
 *
 * 台面是一个真的根（真库、真项目行、真活物），来源一颗都不装：这一格只从项目行读出来，与装了什么
 * 来源无关 —— 装了就变成在判那些来源。
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../test/bed.js";
import { reloadWorkspace } from "./reload.js";

/** 起过的台面：`afterEach` 逐个删掉临时目录 */
const opened: { root: string }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await rm(one.root, { recursive: true, force: true });
});

/** 一个项目：行上的 id 与它的目录（目录是绝对路径，`Workspaces.ensure` 归一过的那一份） */
interface Project {
  readonly id: string;
  readonly cwd: string;
}

/**
 * 一份台面：一个临时数据根、一份空配置（这一条不判模型）、给定的那几个项目目录。
 *
 * 不装任何来源、不起端点：这一条判的是回执那一格从项目行读出来的东西。
 */
async function bed(names: readonly string[]): Promise<{ app: App; projects: Project[] }> {
  const root = await mkdtemp(join(tmpdir(), "agents-reload-"));
  opened.push({ root });
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => ({ version: 2 }), write: async () => {} },
    paths: pathsUnder(root),
    seed: testSeed(),
  });
  const projects: Project[] = [];
  for (const name of names) {
    const cwd = join(root, name);
    await mkdir(cwd, { recursive: true });
    projects.push({ id: app.workspaces.ensure(cwd).id, cwd });
  }
  return { app, projects };
}

describe("workspace.reload 的回执：这一趟没刷到的那几个项目", () => {
  it("两个项目里刷了一个：`notRefreshed` 恰好是另一个，带上它的 cwd 与 live", async () => {
    const { app, projects } = await bed(["one", "two"]);
    const [one, two] = projects;
    // 另一个项目有活物（`Workspaces.open` 就是造活物的那一处）：它那份清单仍是旧的，而且有人在用
    await app.workspaces.open(two!.id);

    const report = await reloadWorkspace(app, one!.id);

    expect(report.notRefreshed).toEqual([{ workspaceId: two!.id, cwd: two!.cwd, live: true }]);
  }, 30_000);

  it("只有一个项目：这一格是空数组（没有别的项目，不是没算出来）", async () => {
    const { app, projects } = await bed(["only"]);

    const report = await reloadWorkspace(app, projects[0]!.id);

    expect(report.notRefreshed).toEqual([]);
  }, 30_000);
});
