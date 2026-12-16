/**
 * 插件那一层最外面那两格：清单怎么读、一层目录怎么扫、状态表怎么读写（`TRD.md` §6.6）。
 *
 * 这一份不装宿主、不起根：它盯的是「一颗插件在盘上长什么样算数」与「一份 `plugins.json` 什么样算坏」，
 * 两条都是后面那一份（`acceptance.test.ts`）的前置条件，也是坏插件点名的第一半（错在哪、说的是哪一颗）。
 *
 * 判据都从外面看：盘上放什么、交回来的是什么，不看内部字段。
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { discoverPlugins } from "./discover.js";
import { readManifest } from "./manifest.js";
import { readPluginState, writePluginState } from "./state.js";

const opened: string[] = [];

afterEach(async () => {
  for (const dir of opened.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "agents-plugin-"));
  opened.push(dir);
  return dir;
}

/** 放一颗插件目录：`manifest` 给 `undefined` 就是「这个目录里没有 plugin.json」 */
async function putPlugin(
  dir: string,
  id: string,
  manifest: unknown,
  entry?: string,
): Promise<string> {
  const pluginDir = join(dir, id);
  await mkdir(pluginDir, { recursive: true });
  if (manifest !== undefined) {
    await writeFile(join(pluginDir, "plugin.json"), JSON.stringify(manifest));
  }
  if (entry !== undefined) await writeFile(join(pluginDir, "index.mjs"), entry);
  return pluginDir;
}

describe("一份清单（plugin.json）", () => {
  const dir = "/tmp/plugins/probe";

  it("entry 与 requires 都读得出来；缺 requires 就是没有依赖；别的键不认也不拒", () => {
    const reading = readManifest("probe", dir, {
      entry: "dist/index.js",
      requires: ["handoff"],
      description: "随便写的",
      version: "0.1.0",
      // 作者自己写的 disabled 不算数：启停状态归宿主
      disabled: true,
    });
    expect(reading).toEqual({
      ok: true,
      manifest: { entry: "dist/index.js", requires: ["handoff"] },
    });
    expect(readManifest("probe", dir, { entry: "index.mjs" })).toEqual({
      ok: true,
      manifest: { entry: "index.mjs", requires: [] },
    });
  });

  it("缺 entry / entry 是绝对路径 / entry 走到目录外面：三种都不装，句子点名哪一颗", () => {
    expect(readManifest("probe", dir, {})).toEqual({
      ok: false,
      problem: { key: "manifest-entry-missing" },
    });
    expect(readManifest("probe", dir, { entry: "/etc/index.mjs" })).toEqual({
      ok: false,
      problem: { key: "manifest-entry-absolute", entry: "/etc/index.mjs" },
    });
    expect(readManifest("probe", dir, { entry: "../other/index.mjs" })).toEqual({
      ok: false,
      problem: { key: "manifest-entry-outside", entry: "../other/index.mjs" },
    });
  });

  it("清单里的 id 与目录名不一致就拒（相同视作冗余，收下）", () => {
    expect(readManifest("probe", dir, { id: "other", entry: "index.mjs" })).toEqual({
      ok: false,
      problem: { key: "manifest-id-mismatch", declared: '"other"' },
    });
    expect(readManifest("probe", dir, { id: "probe", entry: "index.mjs" }).ok).toBe(true);
  });

  it("requires 不是一列字符串、清单不是一个对象：都不装", () => {
    expect(readManifest("probe", dir, { entry: "index.mjs", requires: "handoff" })).toEqual({
      ok: false,
      problem: { key: "manifest-requires-invalid" },
    });
    expect(readManifest("probe", dir, { entry: "index.mjs", requires: [""] }).ok).toBe(false);
    expect(readManifest("probe", dir, [])).toEqual({
      ok: false,
      problem: { key: "manifest-not-object" },
    });
  });
});

describe("扫一层插件目录", () => {
  it("目录不在就是一颗都没有，而且**不建它**：空数据根起一遍宿主，盘上不该多出一个空目录", async () => {
    const root = await tempDir();
    const dir = join(root, "v2", "plugins");
    expect(await discoverPlugins(dir)).toEqual({ candidates: [], failures: [] });
    await expect(stat(dir)).rejects.toThrow();
  });

  it("一个子目录一颗插件，按 id 排；直接放在这一层的文件不是候选", async () => {
    const root = await tempDir();
    const dir = join(root, "plugins");
    await putPlugin(dir, "zebra", { entry: "index.mjs" }, "export default () => {}");
    await putPlugin(
      dir,
      "alpha",
      { entry: "index.mjs", requires: ["zebra"] },
      "export default () => {}",
    );
    // 直接放一个文件：不是插件（一个插件一个目录），也不算失败
    await writeFile(join(dir, "stray.mjs"), "export default () => {}");

    const found = await discoverPlugins(dir);
    expect(found.failures).toEqual([]);
    expect(found.candidates.map((one) => one.id)).toEqual(["alpha", "zebra"]);
    expect(found.candidates[0]).toMatchObject({
      id: "alpha",
      requires: ["zebra"],
      entryPath: join(dir, "alpha", "index.mjs"),
    });
  });

  it("坏的与好的分开交回来：缺清单、清单不是 JSON、清单里 id 对不上", async () => {
    const root = await tempDir();
    const dir = join(root, "plugins");
    await putPlugin(dir, "good", { entry: "index.mjs" }, "export default () => {}");
    await putPlugin(dir, "no-manifest", undefined);
    await putPlugin(dir, "bad-json", { entry: "index.mjs" });
    await writeFile(join(dir, "bad-json", "plugin.json"), "{ not json");
    await putPlugin(dir, "id-mismatch", { id: "other", entry: "index.mjs" });

    const found = await discoverPlugins(dir);
    expect(found.candidates.map((one) => one.id)).toEqual(["good"]);
    expect(found.failures.map((one) => one.id)).toEqual(["bad-json", "id-mismatch", "no-manifest"]);
    const problemOf = (id: string) => found.failures.find((one) => one.id === id)?.problem;
    expect(problemOf("no-manifest")).toEqual({ key: "manifest-missing" });
    expect(problemOf("bad-json")).toMatchObject({
      key: "manifest-not-json",
      file: join(dir, "bad-json", "plugin.json"),
    });
    expect(problemOf("id-mismatch")).toEqual({ key: "manifest-id-mismatch", declared: '"other"' });
  });
});

describe("状态表 plugins.json", () => {
  it("文件不在就是空表（全部启用）；读得出来就是那一列 id", async () => {
    const root = await tempDir();
    const file = join(root, "v2", "plugins.json");
    expect(await readPluginState(file)).toEqual({ ok: true, disabled: [] });
    await writePluginState(file, ["one", "two"]);
    expect(JSON.parse(await readFile(file, "utf-8"))).toEqual({ disabled: ["one", "two"] });
    expect(await readPluginState(file)).toEqual({ ok: true, disabled: ["one", "two"] });
  });

  it("坏 JSON / 形状不对：交回「坏在哪」（不抛、不改文件）", async () => {
    const root = await tempDir();
    const file = join(root, "plugins.json");
    await writeFile(file, "{ not json");
    expect(await readPluginState(file)).toMatchObject({
      ok: false,
      problem: { key: "state-not-json", file },
    });
    // 文件一个字节不改
    expect(await readFile(file, "utf-8")).toBe("{ not json");

    await writeFile(file, JSON.stringify({ disabled: "one" }));
    expect(await readPluginState(file)).toEqual({
      ok: false,
      problem: { key: "state-wrong-shape", file },
    });
    await writeFile(file, JSON.stringify({ disabled: [1] }));
    expect((await readPluginState(file)).ok).toBe(false);
    await writeFile(file, JSON.stringify([]));
    expect((await readPluginState(file)).ok).toBe(false);
    // `{}` 也算形状不对：宿主自己写出来的一定带 `disabled`，所以那份不是我们写的
    await writeFile(file, JSON.stringify({}));
    expect((await readPluginState(file)).ok).toBe(false);
  });

  it("写回是临时文件 + rename：目录不在就建出来，盘上不留半份", async () => {
    const root = await tempDir();
    const file = join(root, "v2", "plugins.json");
    await writePluginState(file, ["one"]);
    const entries = await readdir(join(root, "v2"));
    expect(entries).toEqual(["plugins.json"]);
    expect(await readFile(file, "utf-8")).toBe('{\n  "disabled": [\n    "one"\n  ]\n}\n');
  });
});
