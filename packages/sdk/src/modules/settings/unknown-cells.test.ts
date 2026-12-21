import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App, type Paths } from "../../app/App.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed } from "../../../test/bed.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../../plugins/definitions/index.js";
import { ConfigPlugin } from "../../plugins/config/index.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface Bench {
  readonly app: App;
  readonly paths: Paths;

  readonly warnings: string[];
}

async function bench(): Promise<Bench> {
  const root = await tempDir("agents-unknown-cells-");
  roots.push(root);
  const paths = pathsUnder(root);
  const warnings: string[] = [];
  const app = new App({
    paths,
    log: {
      info: (line) => warnings.push(line),
      warn: (line) => warnings.push(line),
      error: (line) => warnings.push(line),
    },
    seed: testSeed(),
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  await app.start();
  return { app, paths, warnings };
}

describe("实体行里的未知格：点名一次", () => {
  it("`models` 与 `imageModels` 各多一个格：各说一句，重读不再说；那一格不删也不改", async () => {
    const { app, warnings } = await bench();

    app.store.models.put({
      id: "mine",
      endpointId: "test-endpoint",
      modelName: "mine",
      family: "chat-completions",
      smokeNote: 1,
    });
    app.store.imageModels.put({
      id: "img",
      endpointId: "test-endpoint",
      modelName: "img",
      smokeNote: 1,
    });

    await app.config.reload();

    const said = warnings.filter((line) => line.includes("smokeNote"));
    expect(said).toEqual([
      'Cannot read models[1].smokeNote of "mine": unknown field, ignored',
      'Cannot read imageModels[0].smokeNote of "img": unknown field, ignored',
    ]);

    expect(app.store.models.get("mine")?.smokeNote).toBe(1);
    expect(app.store.imageModels.get("img")?.smokeNote).toBe(1);

    await app.config.reload();
    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual(said);
  });
});

describe("助手定义文件里的未知格：点名一次", () => {
  it("`agents/<id>.json` 里多一个格：整目录读与按 id 现读各走一遍，合起来只说一句", async () => {
    const { app, paths, warnings } = await bench();
    const file = join(paths.agentsDir, "mine.json");
    await mkdir(paths.agentsDir, { recursive: true });

    await writeFile(
      file,
      JSON.stringify({
        version: 2,
        id: "mine",
        messages: [{ role: "system", content: "写下这条定义的那句话" }],
        smokeNote: true,
      }),
      "utf8",
    );

    await app.definitions.load();
    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual([]);

    expect(app.definitions.list().some((one) => one.id === "mine")).toBe(true);
    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual([
      `Cannot read smokeNote of "${file}": unknown field, ignored`,
    ]);

    expect(app.definitions.document("mine")?.smokeNote).toBe(true);

    await app.definitions.refresh("mine");
    await app.definitions.refresh("mine");
    expect(warnings.filter((line) => line.includes("smokeNote"))).toHaveLength(1);
  });
});
