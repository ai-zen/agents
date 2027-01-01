import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App, type Paths } from "../../app/App.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed } from "../../../test/bed.js";
import { writeModelsDocument } from "../models/file.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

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
    without: ["sqlite-store", "file-blobs"],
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
  await app.start();
  return { app, paths, warnings };
}

describe("实体行里的未知格：点名一次", () => {
  it("`text_models` 与 `image_models` 各多一个格：各说一句，重读不再说；那一格不删也不改", async () => {
    const { app, paths, warnings } = await bench();
    const doc = {
      endpoints: [],
      text_models: [
        {
          id: "mine",
          endpoint_id: "test-endpoint",
          model_name: "mine",
          family: "chat-completions",
          smokeNote: 1,
        },
      ],
      image_models: [
        {
          id: "img",
          endpoint_id: "test-endpoint",
          model_name: "img",
          smokeNote: 1,
        },
      ],
    };
    await writeModelsDocument(paths.modelsFile, doc);

    await app.models.reload();

    const said = warnings.filter((line) => line.includes("smokeNote"));
    expect(said).toEqual([
      'Cannot read text_models[1].smokeNote of "mine": unknown field, ignored',
      'Cannot read image_models[0].smokeNote of "img": unknown field, ignored',
    ]);

    expect(await readFile(paths.modelsFile, "utf-8")).toContain("smokeNote");

    await app.models.reload();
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

    await app.agents.load();
    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual([]);

    expect(app.agents.list().some((one) => one.id === "mine")).toBe(true);
    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual([
      `Cannot read smokeNote of agent definition "${file}": unknown field, ignored`,
    ]);

    expect(app.agents.document("mine")?.smokeNote).toBe(true);

    await app.agents.refresh("mine");
    await app.agents.refresh("mine");
    expect(warnings.filter((line) => line.includes("smokeNote"))).toHaveLength(1);
  });
});
