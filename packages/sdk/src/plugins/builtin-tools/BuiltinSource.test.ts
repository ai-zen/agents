import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { Permissions } from "../../modules/definition/Permissions.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../../test/bed.js";
import { AsyncTasksPlugin } from "../async-tasks/index.js";
import { BuiltinToolsPlugin } from "./index.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { DefinitionsPlugin } from "../definitions/index.js";
import { ConfigPlugin } from "../config/index.js";
import { SettingsPlugin } from "../settings/index.js";

const TOOL_NAMES = [
  "cwd",
  "read",
  "inspect_file",
  "write",
  "exec",
  "batch_edit",
  "edit",
  "spawn",
  "view_image",
  "generate_image",
  "async_exec",
  "async_timeout",
];

const REMOVED_NAMES = [
  "exist",
  "ls",
  "mkdir",
  "rm",
  "rename",
  "copy",
  "glob",
  "find_text",
  "sleep",
  "download_file",
];

const opened: { readonly root: string }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await rm(one.root, { recursive: true, force: true });
});

const ALLOW_ALL: Permissions = {
  tools: { allow: ["*"] },
  skills: { allow: ["*"] },
  mcps: { allow: ["*"] },
};

const MODEL = { input: ["text", "image"] as ("text" | "image" | "file")[], tools: true };

async function assembledTools(): Promise<{
  readonly names: readonly string[];
  readonly namesOnReport: readonly string[];
  readonly descriptions: readonly string[];
}> {
  const root = await mkdtemp(join(tmpdir(), "agents-builtin-tools-"));
  opened.push({ root });
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });

  const base = testSeed();
  const app = new App({
    paths: pathsUnder(root),
    seed: {
      ...base,
      config: {
        ...base.config,
        imageModels: [
          {
            id: "test-image-model",
            name: "Test image model",
            endpointId: "test-endpoint",
            modelName: "test-image-model",
            defaultSize: "1024x1024",
          },
        ],
        defaultImageModel: "test-image-model",
      },
    },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());

  app.use(new BuiltinToolsPlugin());
  app.use(new AsyncTasksPlugin());
  await app.start();

  const workspace = await app.workspaces.open(app.workspaces.ensure(cwd).id);
  const assembled = workspace.assembly({ model: MODEL, permissions: ALLOW_ALL, shape: "human" });
  return {
    names: assembled.tools.map((tool) => tool.name),
    namesOnReport: assembled.report.map((entry) => entry.name),
    descriptions: assembled.tools.map((tool) => tool.description),
  };
}

describe("内置工具的清单", () => {
  it("留下的就是那 12 把，次序照注册表；装配报告里没有一条被拒的名字", async () => {
    const { names, namesOnReport } = await assembledTools();

    expect(names).toEqual(TOOL_NAMES);
    expect(namesOnReport).toEqual([]);
  });

  it("删掉的那 10 个名字一个都不在清单里（`mkdir` / `rm` / `exist` 本来没有判据，这一条就是它们的判据）", async () => {
    const { names } = await assembledTools();

    expect(names.filter((name) => REMOVED_NAMES.includes(name))).toEqual([]);
  });

  it("每把的 description 都写了东西（空的那几把等于没有那一条声明）", async () => {
    const { descriptions } = await assembledTools();

    expect(descriptions.filter((text) => text.length === 0)).toEqual([]);
  });
});
