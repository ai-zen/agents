import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { pathsFor } from "../../app/paths.js";
import { GuardPlugin } from "../../plugins/guard/index.js";
import { DEFAULT_GUARD_LINE } from "../../plugins/guard/cells.js";
import { DEFAULT_HANDOFF_LINE, HandoffPlugin } from "../../plugins/handoff/index.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { testSeed } from "../../../test/bed.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../../plugins/definitions/index.js";
import { ConfigPlugin } from "../../plugins/config/index.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";

async function appWith(
  plugins: readonly Plugin[] = [],
  prepare?: (agentsDir: string) => Promise<void>,
): Promise<{ app: App; agentsDir: string; warnings: string[] }> {
  const root = await mkdtemp(join(tmpdir(), "agents-definition-rows-"));
  const paths = { ...pathsFor(root), homeDir: root };
  await mkdir(paths.agentsDir, { recursive: true });
  if (prepare !== undefined) await prepare(paths.agentsDir);
  const warnings: string[] = [];
  const app = new App({
    seed: testSeed(),
    paths,
    log: {
      info: (line) => warnings.push(line),
      warn: (line) => warnings.push(line),
      error: (line) => warnings.push(line),
    },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  for (const plugin of plugins) app.use(plugin);
  await app.start();
  return { app, agentsDir: paths.agentsDir, warnings };
}

async function writeAgent(
  agentsDir: string,
  id: string,
  extra: Record<string, unknown>,
): Promise<void> {
  await writeFile(
    join(agentsDir, `${id}.json`),
    JSON.stringify({
      version: 2,
      id,
      messages: [{ role: "system", content: "写下这条定义的那句话" }],
      ...extra,
    }),
    "utf8",
  );
}

describe("定义行的扩展格：两条用量阈值由 handoff / guard 认领", () => {
  it("装了那两颗：文件里写着的读得出来，没写的落到那两颗各自的缺省", async () => {
    const { app, agentsDir } = await appWith([new HandoffPlugin(), new GuardPlugin()]);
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
      messages: [{ role: "system", content: "写下这条定义的那句话" }],
    };

    const bare = (await appWith()).app;
    expect(bare.definitions.toAdd(document).document.id).toBe("fresh");

    const withHandoff = (await appWith([new HandoffPlugin()])).app;
    expect(() => withHandoff.definitions.toAdd(document)).toThrowError(
      /交接阈值必须是数字：tokenThresholds\.handoff/,
    );

    const both = (await appWith([new HandoffPlugin(), new GuardPlugin()])).app;
    expect(() =>
      both.definitions.toAdd({ ...document, tokenThresholds: { handoff: 1_000 } }),
    ).toThrowError(/防护阈值必须是数字：tokenThresholds\.guard/);
    expect(() =>
      both.definitions.toAdd({ ...document, tokenThresholds: { handoff: 2_000, guard: 1_000 } }),
    ).toThrowError(/交接阈值必须低于防护阈值/);
    expect(
      both.definitions.toAdd({ ...document, tokenThresholds: { handoff: 1_000, guard: 2_000 } })
        .document.id,
    ).toBe("fresh");
  });

  it("产品装序（definitions 先装、handoff / guard 后装）：不重读也带文件里写的阈值", async () => {
    const { app } = await appWith([new HandoffPlugin(), new GuardPlugin()], async (agentsDir) => {
      await writeAgent(agentsDir, "written", { tokenThresholds: { handoff: 1_000, guard: 2_000 } });
    });

    const written = app.definitions.get("written");
    expect(written?.handoffThreshold).toBe(1_000);
    expect(written?.guardThreshold).toBe(2_000);
    expect(app.definitions.list().find((one) => one.id === "written")?.guardThreshold).toBe(2_000);
  });

  it("首起：出厂默认定义的 tokenThresholds 不当未知键点名，阈值读得出来", async () => {
    const { app, warnings } = await appWith([new HandoffPlugin(), new GuardPlugin()]);

    const listed = app.definitions.list();
    expect(listed.find((one) => one.id === "default")?.handoffThreshold).toBe(400_000);
    expect(listed.find((one) => one.id === "default")?.guardThreshold).toBe(800_000);

    expect(warnings.filter((line) => line.includes("unknown field"))).toEqual([]);
  });

  it("真未知的键：读的时候点名一次，读几遍都只报一条", async () => {
    const { app, agentsDir, warnings } = await appWith(
      [new HandoffPlugin(), new GuardPlugin()],
      async (agentsDir) => {
        await writeAgent(agentsDir, "extra", { smokeNote: "x" });
      },
    );

    expect(app.definitions.get("extra")?.id).toBe("extra");
    expect(app.definitions.get("extra")?.id).toBe("extra");
    expect(app.definitions.list().some((one) => one.id === "extra")).toBe(true);

    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual([
      `Cannot read smokeNote of "${join(agentsDir, "extra.json")}": unknown field, ignored`,
    ]);
  });
});
