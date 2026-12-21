import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../../test/bed.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../../plugins/definitions/index.js";
import { ConfigPlugin } from "../../plugins/config/index.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";

const opened: { root: string }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await rm(one.root, { recursive: true, force: true });
});

interface Project {
  readonly id: string;
  readonly cwd: string;
}

async function bed(names: readonly string[]): Promise<{ app: App; projects: Project[] }> {
  const root = await mkdtemp(join(tmpdir(), "agents-reload-"));
  opened.push({ root });
  const app = new App({
    paths: pathsUnder(root),
    seed: testSeed(),
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  await app.start();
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

    await app.workspaces.open(two!.id);

    const report = await app.workspaces.reload(one!.id);

    expect(report.notRefreshed).toEqual([{ workspaceId: two!.id, cwd: two!.cwd, live: true }]);
  }, 30_000);

  it("只有一个项目：这一格是空数组（没有别的项目，不是没算出来）", async () => {
    const { app, projects } = await bed(["only"]);

    const report = await app.workspaces.reload(projects[0]!.id);

    expect(report.notRefreshed).toEqual([]);
  }, 30_000);
});
