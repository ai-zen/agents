import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { pathsFor } from "../../app/paths.js";
import { GuardPlugin } from "../guard/index.js";
import { DEFAULT_GUARD_LINE } from "../guard/cells.js";
import { DEFAULT_HANDOFF_LINE, HandoffPlugin } from "../handoff/index.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { testSeed } from "../../../test/bed.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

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
    without: ["sqlite-store", "file-blobs"],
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
    await writeAgent(agentsDir, "written", { token_thresholds: { handoff: 1_000, guard: 2_000 } });
    await writeAgent(agentsDir, "silent", {});
    await app.agents.load();

    const written = app.agents.get("written");
    expect(written?.handoff_threshold).toBe(1_000);
    expect(written?.guard_threshold).toBe(2_000);

    const silent = app.agents.get("silent");
    expect(silent?.handoff_threshold).toBe(DEFAULT_HANDOFF_LINE);
    expect(silent?.guard_threshold).toBe(DEFAULT_GUARD_LINE);
  });

  it("一颗都不装：那两格不在（不是「在但是 0」，是 `ext` 那一袋空着）", async () => {
    const { app, agentsDir } = await appWith();
    await writeAgent(agentsDir, "written", { token_thresholds: { handoff: 1_000, guard: 2_000 } });
    await app.agents.load();

    const definition = app.agents.get("written");
    expect(definition).toBeDefined();
    expect(definition?.ext).toEqual({});
    expect("handoff_threshold" in (definition ?? {})).toBe(false);
    expect("guard_threshold" in (definition ?? {})).toBe(false);
  });

  it("写盘那一判跟着认领方走：装了才要求，一颗都不装就写进去", async () => {
    const document = {
      id: "fresh",
      messages: [{ role: "system", content: "写下这条定义的那句话" }],
    };

    const bare = (await appWith()).app;
    expect(bare.agents.toAdd(document).document.id).toBe("fresh");

    const withHandoff = (await appWith([new HandoffPlugin()])).app;
    expect(() => withHandoff.agents.toAdd(document)).toThrowError(
      /handoff threshold of agent definition "fresh" must be a number: token_thresholds\.handoff/,
    );

    const both = (await appWith([new HandoffPlugin(), new GuardPlugin()])).app;
    expect(() =>
      both.agents.toAdd({ ...document, token_thresholds: { handoff: 1_000 } }),
    ).toThrowError(
      /guard threshold of agent definition "fresh" must be a number: token_thresholds\.guard/,
    );
    expect(() =>
      both.agents.toAdd({ ...document, token_thresholds: { handoff: 2_000, guard: 1_000 } }),
    ).toThrowError(/handoff threshold must be lower than the guard threshold/);
    expect(
      both.agents.toAdd({ ...document, token_thresholds: { handoff: 1_000, guard: 2_000 } })
        .document.id,
    ).toBe("fresh");
  });

  it("产品装序（agents 先装、handoff / guard 后装）：不重读也带文件里写的阈值", async () => {
    const { app } = await appWith([new HandoffPlugin(), new GuardPlugin()], async (agentsDir) => {
      await writeAgent(agentsDir, "written", {
        token_thresholds: { handoff: 1_000, guard: 2_000 },
      });
    });

    const written = app.agents.get("written");
    expect(written?.handoff_threshold).toBe(1_000);
    expect(written?.guard_threshold).toBe(2_000);
    expect(app.agents.list().find((one) => one.id === "written")?.guard_threshold).toBe(2_000);
  });

  it("首起：出厂默认定义的 token_thresholds 不当未知键点名，阈值读得出来", async () => {
    const { app, warnings } = await appWith([new HandoffPlugin(), new GuardPlugin()]);

    const listed = app.agents.list();
    expect(listed.find((one) => one.id === "default")?.handoff_threshold).toBe(400_000);
    expect(listed.find((one) => one.id === "default")?.guard_threshold).toBe(800_000);

    expect(warnings.filter((line) => line.includes("unknown field"))).toEqual([]);
  });

  it("真未知的键：读的时候点名一次，读几遍都只报一条", async () => {
    const { app, agentsDir, warnings } = await appWith(
      [new HandoffPlugin(), new GuardPlugin()],
      async (agentsDir) => {
        await writeAgent(agentsDir, "extra", { smokeNote: "x" });
      },
    );

    expect(app.agents.get("extra")?.id).toBe("extra");
    expect(app.agents.get("extra")?.id).toBe("extra");
    expect(app.agents.list().some((one) => one.id === "extra")).toBe(true);

    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual([
      `Cannot read smokeNote of agent definition "${join(agentsDir, "extra.json")}": unknown field, ignored`,
    ]);
  });
});

describe("agents/*.json 旧 camel 键迁移", () => {
  it("旧键读得出、写回 snake，未知键保留", async () => {
    const { app, agentsDir } = await appWith(
      [new HandoffPlugin(), new GuardPlugin()],
      async (agentsDir) => {
        await writeFile(
          join(agentsDir, "legacy.json"),
          `${JSON.stringify(
            {
              version: 2,
              id: "legacy",
              name: "Legacy",
              description: "legacy agent",
              modelId: "test-model",
              modelParams: { reasoningLevel: "high" },
              tokenThresholds: { handoff: 1_000, guard: 2_000 },
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-02T00:00:00.000Z",
              custom: true,
              permissions: { tools: { allow: ["*"] } },
              messages: [{ role: "system", content: "legacy prompt" }],
              unknownKey: "keep-me",
            },
            null,
            2,
          )}\n`,
          "utf8",
        );
      },
    );

    const definition = app.agents.get("legacy");
    expect(definition).toMatchObject({
      id: "legacy",
      model_id: "test-model",
      model_params: { reasoning_level: "high" },
      handoff_threshold: 1_000,
      guard_threshold: 2_000,
    });

    const onDisk = JSON.parse(await readFile(join(agentsDir, "legacy.json"), "utf-8")) as Record<
      string,
      unknown
    >;
    expect(onDisk).toMatchObject({
      model_id: "test-model",
      model_params: { reasoning_level: "high" },
      token_thresholds: { handoff: 1_000, guard: 2_000 },
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-02T00:00:00.000Z",
      unknownKey: "keep-me",
    });
    for (const legacy of [
      "modelId",
      "modelParams",
      "reasoningLevel",
      "tokenThresholds",
      "createdAt",
      "updatedAt",
    ]) {
      expect(onDisk).not.toHaveProperty(legacy);
    }
  }, 30_000);
});
