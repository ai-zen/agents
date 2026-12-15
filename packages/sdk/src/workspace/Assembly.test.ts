/**
 * 装配那一趟的日志出口（`TRD.md` §5.3）：`report` 里每一条被拒的名字各写一行，空报告一行不写。
 *
 * 这一份钉的是「事后翻得到」这件事：技能明明在项目目录里、模型却看不见，原因只有两处说得出 ——
 * 按需问的 `host.diagnostics`（要人在场）与这一条日志（翻记录就行）。所以断言读的是交进根的那一份
 * `Log`（与 `McpConfig.test.ts` / `asyncTasks.test.ts` 同一个写法），不是把 stderr 换掉。
 *
 * 台面是真的：一个技能真的落在 `<项目>/.ai-zen/skills/<名字>/SKILL.md` 上，装配真的走
 * `Workspaces.open` 那一趟（发现 → 候选 → 权限），没有一处替身替装配说话。
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import type { Permissions } from "../definition/Permissions.js";
import { skills } from "../plugins/skills/index.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../test/bed.js";

/** 起过的台面：`afterEach` 逐个删掉临时目录 */
const opened: { root: string }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await rm(one.root, { recursive: true, force: true });
});

/** 一份模型事实：这一份装配不碰出网，收文本、发工具就够 */
const testModel = { input: ["text"] as ("text" | "image" | "file")[], tools: true };

/**
 * 一个项目目录 + 一个装了这个目录里那份技能的根。日志交一个收进数组的 sink：
 * 装配写的那几行从这里读，一条也不落到 stderr 上。
 */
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
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    // 这一份不读配置也不读定义：装配只问交进去的那四维权限与模型事实
    config: { read: async () => ({ version: 2 }), write: async () => {} },
    log: { warn: push, error: push },
    paths: pathsUnder(root),
    seed: testSeed(),
  });
  // 只装技能那一颗：这一份判的是它那个来源报上来的名字怎么被拒、拒了写哪一行
  app.install(skills);
  return { app, cwd, lines };
}

/** 这一趟装配：`Workspaces.open` 把发现跑完，`assembly` 每次现算 */
async function assembled(
  bed: { readonly app: App; readonly cwd: string },
  permissions: Permissions,
): Promise<{ readonly report: readonly { readonly name: string }[] }> {
  const row = bed.app.workspaces.ensure(bed.cwd);
  const workspace = await bed.app.workspaces.open(row.id);
  return workspace.assembly({ model: testModel, permissions, shape: "human" });
}

describe("装配的日志出口（§5.3 的「report 同时写一条日志」）", () => {
  it("目录里那个技能被权限拒的时候，日志里有一行带着它的名字与那一维", async () => {
    const bed = await bedWithSkill("review");
    const result = await assembled(bed, {
      tools: { allow: ["*"] },
      // 明写不许：拒因是 `denied`，日志要说出是「deny 名单里写了它」而不是「allow 名单里没写」
      skills: { deny: ["review"] },
      subagents: { allow: ["*"] },
      mcps: { allow: ["*"] },
    });

    expect(result.report.map((one) => one.name)).toContain("review");
    // 一行一条拒因，不是把整份报告挤成一行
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
      subagents: { allow: ["*"] },
      mcps: { allow: ["*"] },
    });

    expect(result.report).toHaveLength(0);
    expect(bed.lines).toHaveLength(0);
  });
});
