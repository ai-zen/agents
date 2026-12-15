/**
 * 定义行那两格扩展的用例：**两条用量阈值归模块认领**（`TRD.md` §4.2 / §4.3）。
 *
 * 三条判据，各盯一个错法：
 *
 * 1. **装了那一颗，定义行上才有那一格** —— 而且文件里写着的读得出来、没写的落到那一颗自己的缺省
 *    （`DEFAULT_HANDOFF_LINE` / `DEFAULT_GUARD_LINE`），不是核心拿一个数糊上；
 * 2. **不装就没有那一格** —— §4.2 末句。这一条与 1 是同一个动作的两面：认领发生在装配期，而行是读
 *    文件那一刻折的；
 * 3. **写盘那一判跟着认领方走** —— 装了就要求那一个数、两条线的顺序也要对；一颗都不装时同一份文档
 *    写得进去（核心不许替一个不在的模块拒它）。
 *
 * 用例自己写一份最小的出厂清单（`test/bed.ts` 的 `testSeed`）：这一份判的不是「出厂带哪几条模型」。
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import { guard } from "../plugins/guard/index.js";
import { DEFAULT_GUARD_LINE } from "../plugins/guard/cells.js";
import { DEFAULT_HANDOFF_LINE, handoff } from "../plugins/handoff/index.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { testSeed } from "../../test/bed.js";
import { definitionToAdd } from "./edits.js";

/** 一个数据根 + 一颗根；插件由调用方自己装（装与不装就是这几条用例的判据） */
async function appWith(): Promise<{ app: App; agentsDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "agents-definition-rows-"));
  const agentsDir = join(root, "agents");
  await mkdir(agentsDir, { recursive: true });
  const app = new App({
    seed: testSeed(),
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => ({}), write: async () => {} },
    paths: {
      dataRoot: root,
      databaseFile: join(root, "db.sqlite"),
      blobDir: join(root, "blobs"),
      configFile: join(root, "config.json"),
      agentsDir,
      subAgentsDir: join(root, "sub-agents"),
      homeDir: root,
    },
  });
  return { app, agentsDir };
}

/** 一份带 `function` 都不用、只要有身份的文档：这几条用例只读那两格 */
async function writeAgent(
  agentsDir: string,
  id: string,
  extra: Record<string, unknown>,
): Promise<void> {
  await writeFile(
    join(agentsDir, `${id}.json`),
    JSON.stringify({
      id,
      messages: [{ role: "system", content: "写下这一条的那一句" }],
      ...extra,
    }),
    "utf8",
  );
}

describe("定义行的扩展格：两条用量阈值由 handoff / guard 认领", () => {
  it("装了那两颗：文件里写着的读得出来，没写的落到那两颗各自的缺省", async () => {
    const { app, agentsDir } = await appWith();
    app.install(handoff);
    app.install(guard);
    await writeAgent(agentsDir, "written", { tokenThresholds: { handoff: 1_000, guard: 2_000 } });
    await writeAgent(agentsDir, "silent", {});
    await app.definitions.load();

    const written = app.definitions.get("written");
    expect(written?.handoffThreshold).toBe(1_000);
    expect(written?.guardThreshold).toBe(2_000);

    const silent = app.definitions.get("silent");
    expect(silent?.handoffThreshold).toBe(DEFAULT_HANDOFF_LINE);
    expect(silent?.guardThreshold).toBe(DEFAULT_GUARD_LINE);
  });

  it("一颗都不装：那两格不在（不是「在但是 0」，是 `ext` 那一袋空着）", async () => {
    const { app, agentsDir } = await appWith();
    await writeAgent(agentsDir, "written", { tokenThresholds: { handoff: 1_000, guard: 2_000 } });
    await app.definitions.load();

    const definition = app.definitions.get("written");
    expect(definition).toBeDefined();
    expect(definition?.ext).toEqual({});
    expect("handoffThreshold" in (definition ?? {})).toBe(false);
    expect("guardThreshold" in (definition ?? {})).toBe(false);
  });

  it("写盘那一判跟着认领方走：装了才要求，一颗都不装就写进去", async () => {
    const document = {
      id: "fresh",
      messages: [{ role: "system", content: "写下这一条的那一句" }],
    };

    // 一颗都不装：这一格不在，也不该有人要求它
    const bare = (await appWith()).app;
    expect(definitionToAdd(bare, document).document.id).toBe("fresh");

    // 装了 handoff：交接线缺了就是缺了（错句写得清是哪一格）
    const withHandoff = (await appWith()).app;
    withHandoff.install(handoff);
    expect(() => definitionToAdd(withHandoff, document)).toThrowError(
      /交接阈值得是数字：tokenThresholds\.handoff/,
    );

    // 装了 guard：防护线也要求；两条线的顺序归它判
    const both = (await appWith()).app;
    both.install(handoff);
    both.install(guard);
    expect(() =>
      definitionToAdd(both, { ...document, tokenThresholds: { handoff: 1_000 } }),
    ).toThrowError(/防护阈值得是数字：tokenThresholds\.guard/);
    expect(() =>
      definitionToAdd(both, { ...document, tokenThresholds: { handoff: 2_000, guard: 1_000 } }),
    ).toThrowError(/交接线必须低于防护线/);
    expect(
      definitionToAdd(both, { ...document, tokenThresholds: { handoff: 1_000, guard: 2_000 } })
        .document.id,
    ).toBe("fresh");
  });
});
