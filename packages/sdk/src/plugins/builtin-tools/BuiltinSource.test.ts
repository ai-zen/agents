/**
 * 内置工具那一份清单（`TRD.md` §8）：22 把收窄到 12 把之后的名单。
 *
 * 为什么这一条要在 `pnpm test` 里，而不是只留在 `scripts/core-tools.mjs`：被删的那 10 把里有 3 把
 * （`mkdir` / `rm` / `exist`）本来一条判据都没有 —— 名单上少一把、或者删掉的名字又长回来，别的用例
 * 一条都不红。
 *
 * 台面是**装配之后**那一份，不是把类一个个 new 出来：`Workspaces.open` → `assembly` 走完三道筛，
 * 交回的就是模型手上那 12 把（`ChatRequest.tools` 那一份的来源）。
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { Permissions } from "../../definition/Permissions.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../../test/bed.js";
import { asyncTasks } from "../async-tasks/index.js";
import { builtinTools } from "./index.js";

/** 收窄之后那 12 把，次序就是模型看到的那个次序 */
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

/** 2026-12-16 删掉的那 10 把：一条 `exec` 加系统命令能替的 */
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

/** 起过的台面：`afterEach` 逐个删掉临时目录 */
const opened: { readonly root: string }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await rm(one.root, { recursive: true, force: true });
});

/** 这一份放行四维；模型收文本也收图，于是 12 把里没有一把是「这台宿主的模型用不了」 */
const ALLOW_ALL: Permissions = {
  tools: { allow: ["*"] },
  skills: { allow: ["*"] },
  subagents: { allow: ["*"] },
  mcps: { allow: ["*"] },
};

const MODEL = { input: ["text", "image"] as ("text" | "image" | "file")[], tools: true };

/**
 * 一份临时数据根 + 装了内置工具与后台任务两颗插件的根，交回装配出来的那 12 把。
 *
 * 出厂清单用 `test/bed.ts` 那一份，只补一格图片模型：`generate_image` 的 `requires` 是 `images`，
 * 配了图片模型那一格才在（`App.images`），否则装配那一道会把它报成 `missing-domain` —— 12 把少一把。
 */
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
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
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
  // 只有这两颗：别的插件各自带来源，装进来会让「12 把」这件事变成「装了哪几颗插件」
  app.install(builtinTools);
  app.install(asyncTasks);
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

  it("每把的 description 不超 300 字符：清单是每一次请求都带的那一份，长的那几条把设计理由搬进了代码注释", async () => {
    const { descriptions } = await assembledTools();

    // 超长的那几把先把名字与字数列出来：只报一个长度对不上哪个文件的话，改一处要跑一遍才知道
    const overLimit = descriptions
      .map((text, at) => ({ name: TOOL_NAMES[at], length: text.length }))
      .filter((one) => one.length > 300);
    expect(overLimit).toEqual([]);
    expect(descriptions.filter((text) => text.length === 0)).toEqual([]);
  });
});
