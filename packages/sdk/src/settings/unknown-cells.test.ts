/**
 * 未知格那一半（`TODO.md` 第一节第 15 条）：`TRD.md` §18.3 那句「不认它、不动它，但说一句」不只管
 * 设置那一份。三处各点名一次：设置那一份（`settings/Settings.ts`）、`models` / `imageModels` 的条目内
 *（`config/Config.ts`）、助手定义 `agents/<id>.json`（`definition/Definitions.ts`）。头一处第一期就有，
 * 后两处此前一声不响 —— 这一份判的是后两处，所以住在设置这一域里（它们是那次收口的余头，
 * `CONFORMANCE.md` §4.3-6 那一行的第五格）。
 *
 * 判据为什么是这两条：一个谁都不读的格写在那儿，用户以为它生效了（那一版里叫别的名字、或者拼错了
 * 一个字），而宿主一个字不说。反过来的错法是「说"过了头」—— 重读一次说一句，`config.reload()` 挂在
 * 每一台启动与每一次 `workspace.reload` 上、定义的 `refresh()` 挂在每一次会话唤醒上，一句刷满屏就
 * 等于没有（§18.3 同一句话）。所以两条都判两件事：点名一次，而且**只点一次**。
 *
 * 台面是一台真 `App`（真 `Store` 三组、真定义表、`testSeed` 那一份最小的出厂清单），两个读口各叫
 * 各的（`config.reload()` / `definitions.load()` 与 `refresh()`）—— 这两处就是这个判据的全部入口。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App, type Paths } from "../app/App.js";
import { scanSubAgentDir } from "../plugins/subagents/discover.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed } from "../../test/bed.js";

/** 起过的那几份临时目录：`afterEach` 逐个收 */
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface Bench {
  readonly app: App;
  readonly paths: Paths;
  /** 宿主说出来的每一行（`warn` 与 `error` 都在这一条上：这一份判的就是「说没说、说了几次」） */
  readonly warnings: string[];
}

async function bench(): Promise<Bench> {
  const root = await tempDir("agents-unknown-cells-");
  roots.push(root);
  const paths = pathsUnder(root);
  const warnings: string[] = [];
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    paths,
    log: { warn: (line) => warnings.push(line), error: (line) => warnings.push(line) },
    seed: testSeed(),
  });
  return { app, paths, warnings };
}

describe("实体行里的未知格：点名一次", () => {
  it("`models` 与 `imageModels` 各多一个格：各说一句，重读不再说；那一格不删也不改", async () => {
    const { app, warnings } = await bench();
    // 库里那两行：一条模型（`testSeed` 那条出厂模型排在前头，它占第 0 位）与一条图片模型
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
    // 认不出的那一格不删、不改用：它还躺在那两行里
    expect(app.store.models.get("mine")?.smokeNote).toBe(1);
    expect(app.store.imageModels.get("img")?.smokeNote).toBe(1);

    // 重读一遍（`workspace.reload` 那一趟）：同一个格不再说第二次
    await app.config.reload();
    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual(said);
  });
});

describe("助手定义文件里的未知格：点名一次", () => {
  it("`agents/<id>.json` 里多一个格：整目录读与按 id 现读各走一遍，合起来只说一句", async () => {
    const { app, paths, warnings } = await bench();
    const file = join(paths.agentsDir, "mine.json");
    await mkdir(paths.agentsDir, { recursive: true });
    // 这一代自己写的那一份（`version` 是它自己的印记）：多一格谁也不认的 `smokeNote`
    await writeFile(
      file,
      JSON.stringify({
        version: 2,
        id: "mine",
        messages: [{ role: "system", content: "写下这一条的那一句" }],
        smokeNote: true,
      }),
      "utf8",
    );

    await app.definitions.load();
    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual([
      `Cannot read smokeNote of "${file}": unknown field, ignored`,
    ]);
    // 那一格不删、不改写：整份文档原样交回（编辑器读到的就是盘上那一份）
    expect(app.definitions.document("mine")?.smokeNote).toBe(true);

    // 按 id 现读两遍（每一次会话唤醒都读一遍同一个文件）：同一个格不再说
    await app.definitions.refresh("mine");
    await app.definitions.refresh("mine");
    expect(warnings.filter((line) => line.includes("smokeNote"))).toHaveLength(1);
  });
});

describe("子代理定义文件里的未知格：点名一次", () => {
  it("`sub-agents/*.json` 里多一个格：同一句话、同一张认领表；重扫一遍不再说", async () => {
    const { paths, warnings } = await bench();
    const file = join(paths.subAgentsDir, "mine.json");
    await mkdir(paths.subAgentsDir, { recursive: true });
    // 子代理那一份与助手定义同一份文件形状（多一格 `function`）：多写一格谁也不认的 `smokeNote`
    await writeFile(
      file,
      JSON.stringify({
        version: 2,
        id: "mine",
        messages: [
          { role: "system", content: "写下这一条的那一句" },
          { role: "user", content: "活在这里" },
        ],
        function: { name: "mine", description: "那一把", parameters: { type: "object" } },
        smokeNote: true,
      }),
      "utf8",
    );

    const log = { warn: (line: string) => warnings.push(line), error: (line: string) => warnings.push(line) };
    const said = new Map<string, ReadonlySet<string>>();
    const read = await scanSubAgentDir([paths.subAgentsDir], [], log, "own", said);

    expect(read.map((one) => one.function.name)).toEqual(["mine"]);
    expect(warnings.filter((line) => line.includes("smokeNote"))).toEqual([
      `Cannot read smokeNote of "${file}": unknown field, ignored`,
    ]);
    // 重扫一遍（`workspace.reload` 把那一层的缓存作废之后就会重扫）：同一个格不再说
    await scanSubAgentDir([paths.subAgentsDir], [], log, "own", said);
    expect(warnings.filter((line) => line.includes("smokeNote"))).toHaveLength(1);
  });
});
