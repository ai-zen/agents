import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { Permissions } from "../agents/Permissions.js";
import type { Rejection } from "./Assembly.js";
import { SkillsPlugin } from "../skills/index.js";
import { BuiltinToolsPlugin } from "../builtin-tools/index.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../../test/bed.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

const opened: { root: string }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await rm(one.root, { recursive: true, force: true });
});

const testModel = { input: ["text"] as ("text" | "image" | "file")[], tools: true };

async function bedWithSkill(skillName: string): Promise<{
  readonly app: App;
  readonly cwd: string;
  readonly lines: string[];
}> {
  const root = await mkdtemp(join(tmpdir(), "agents-assembly-"));
  opened.push({ root });
  const cwd = join(root, "project");
  await mkdir(join(cwd, ".ai-zen", "skills", skillName), { recursive: true });
  await writeFile(
    join(cwd, ".ai-zen", "skills", skillName, "SKILL.md"),
    `---\nname: ${skillName}\ndescription: A skill the tests put on disk.\n---\n\nRead this when asked.\n`,
    "utf-8",
  );

  const lines: string[] = [];
  const push = (line: string): void => {
    lines.push(line);
  };
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    log: { info: push, warn: push, error: push },
    paths: pathsUnder(root),
    seed: testSeed(),
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));

  app.use(new SkillsPlugin());
  await app.start();
  lines.length = 0;
  return { app, cwd, lines };
}

async function bedWithTools(): Promise<{
  readonly app: App;
  readonly cwd: string;
  readonly lines: string[];
}> {
  const root = await mkdtemp(join(tmpdir(), "agents-assembly-"));
  opened.push({ root });
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });

  const lines: string[] = [];
  const push = (line: string): void => {
    lines.push(line);
  };
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    log: { info: push, warn: push, error: push },
    paths: pathsUnder(root),
    seed: testSeed(),
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new BuiltinToolsPlugin());
  await app.start();
  lines.length = 0;
  return { app, cwd, lines };
}

async function assembled(
  bed: { readonly app: App; readonly cwd: string },
  permissions: Permissions,
): Promise<{ readonly report: readonly Rejection[] }> {
  const row = await bed.app.workspaces.ensure(bed.cwd);
  const workspace = await bed.app.workspaces.open(row.id);
  return await workspace.assembly({ model: testModel, permissions, shape: "human" });
}

describe("装配的日志出口", () => {
  it("目录里那个技能被权限拒的时候，日志里有一行带着它的名字与那一维", async () => {
    const bed = await bedWithSkill("review");
    const result = await assembled(bed, {
      tools: { allow: ["*"] },

      skills: { deny: ["review"] },
      mcps: { allow: ["*"] },
    });

    expect(result.report.map((one) => one.name)).toContain("review");

    const said = bed.lines.filter((line) => line.includes('"review"'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("skills");
    expect(said[0]).toContain("deny list");
  });

  it("没有东西被拒的时候一行日志都不写", async () => {
    const bed = await bedWithSkill("review");
    const result = await assembled(bed, {
      tools: { allow: ["*"] },
      skills: { allow: ["*"] },
      mcps: { allow: ["*"] },
    });

    expect(result.report).toHaveLength(0);
    expect(bed.lines).toHaveLength(0);
  });

  it("模型目录里没有图片模型：generate_image 以 image-models-missing 剔除并记一行", async () => {
    const bed = await bedWithTools();
    const result = await assembled(bed, {
      tools: { allow: ["*"] },
      skills: { allow: [] },
      mcps: { allow: [] },
    });

    expect(result.report).toContainEqual({ name: "generate_image", why: "image-models-missing" });
    expect(bed.lines.some((line) => line.includes("generate_image"))).toBe(true);
  });
});
