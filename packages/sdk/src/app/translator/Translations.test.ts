import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { testSeed, writeSettings } from "../../../test/bed.js";
import type { Plugin } from "../Plugin.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { pathsFor } from "../paths.js";
import { App, type AppDeps } from "../App.js";
import { languageOf } from "./index.js";
import { zh } from "./zh.js";

const SENTENCE = "Choose a handoff method";

const OTHER_SENTENCE = "A sentence with no Chinese translation";

const PLUGIN_TRANSLATION = "这一句是插件登记的中文";

async function mounted(
  document: Record<string, unknown> = {},
  plugins: readonly Plugin[] = [],
  log: { warn: (line: string) => void } = { warn: () => {} },
): Promise<{ app: App; write: (next: Record<string, unknown>) => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "agents-translator-"));

  const paths = { ...pathsFor(root), homeDir: root };
  const deps: AppDeps = {
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: { info: log.warn, warn: log.warn, error: log.warn },
  };

  await writeSettings(paths, settingsOf(document));
  const app = new App(deps);
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  for (const plugin of plugins) app.use(plugin);
  await app.start();

  return {
    app,
    write: async (next) => {
      await writeSettings(paths, settingsOf(next));
      await app.settings.load();
    },
  };
}

function settingsOf(document: Record<string, unknown>): string {
  return document.language === undefined ? "" : JSON.stringify({ language: document.language });
}

describe("app.translator：语言现读，不是快照", () => {
  it("没配 `language` 就按出厂那一档 `en`：直接给出英文源串", async () => {
    const { app } = await mounted();

    expect(app.translator.t(SENTENCE)).toBe(SENTENCE);
  });

  it("改完 `settings.language` 之后下一句就换语言，改回来也是", async () => {
    const { app, write } = await mounted({ language: "zh" });
    expect(app.translator.t(SENTENCE)).toBe(zh[SENTENCE]);

    await write({ language: "en" });
    expect(app.translator.t(SENTENCE)).toBe(SENTENCE);

    await write({ language: "zh" });
    expect(app.translator.t(SENTENCE)).toBe(zh[SENTENCE]);
  });
});

describe("languageOf：未知或空语言回落 en", () => {
  it("识别 en / zh 前缀，其余（含空串）回落到 en 并只警告一次", () => {
    const warnings: string[] = [];
    const log = {
      info: () => {},
      warn: (line: string) => warnings.push(line),
      error: () => {},
    };
    const reported = new Set<string>();

    expect(languageOf("en-US", log, reported)).toBe("en");
    expect(languageOf("zh-CN", log, reported)).toBe("zh");
    expect(languageOf("", log, reported)).toBe("en");
    expect(warnings).toEqual([]);
    expect(languageOf("fr", log, reported)).toBe("en");
    expect(languageOf("fr", log, reported)).toBe("en");
    expect(warnings.filter((line) => line.includes('"fr"'))).toHaveLength(1);
  });
});

describe("app.translator.register：插件登记自己的译文", () => {
  const registryPlugin: Plugin = {
    id: "translations-plugin",
    install(app) {
      app.translator.register({
        en: { [SENTENCE]: "Registered English sentence" },
        zh: { [SENTENCE]: PLUGIN_TRANSLATION },
      });
    },
  };

  it("en 下查到插件登记的英文覆盖；`zh` 下查到插件登记的中文", async () => {
    const { app, write } = await mounted({}, [registryPlugin]);

    expect(app.translator.t(SENTENCE)).toBe("Registered English sentence");

    await write({ language: "zh" });
    expect(app.translator.t(SENTENCE)).toBe(PLUGIN_TRANSLATION);
  });

  it("插件登记的译文压过内置 `zh` 表（先查登记，再查内置）", async () => {
    const { app } = await mounted({ language: "zh" }, [
      {
        id: "override-plugin",
        install(app) {
          app.translator.register({ zh: { [SENTENCE]: "Registered first" } });
        },
      },
    ]);

    expect(app.translator.t(SENTENCE)).toBe("Registered first");
  });

  it("卸载插件就把登记撤掉：回退内置 zh 表，缺译文时回落英文源串并 warn 一次", async () => {
    const warnings: string[] = [];
    const missingPlugin: Plugin = {
      id: "missing-plugin",
      install(app) {
        app.translator.register({ zh: { [OTHER_SENTENCE]: PLUGIN_TRANSLATION } });
      },
    };
    const { app } = await mounted({ language: "zh" }, [missingPlugin], {
      warn: (line) => warnings.push(line),
    });

    await app.unuse("missing-plugin");

    expect(app.translator.t(OTHER_SENTENCE)).toBe(OTHER_SENTENCE);
    expect(warnings.some((line) => line.includes(OTHER_SENTENCE))).toBe(true);
    expect(app.translator.t(SENTENCE)).toBe(zh[SENTENCE]);
  });

  it("旧插件按中文源登记：映射到英文源，中英两处仍命中", async () => {
    const legacyPlugin: Plugin = {
      id: "legacy-plugin",
      install(app) {
        app.translator.register({
          en: { 请选择交接方式: "Legacy plugin English" },
          zh: { 请选择交接方式: "旧插件中文" },
        });
      },
    };
    const { app, write } = await mounted({}, [legacyPlugin]);

    expect(app.translator.t(SENTENCE)).toBe("Legacy plugin English");

    await write({ language: "zh" });
    expect(app.translator.t(SENTENCE)).toBe("旧插件中文");
  });

  it("卸载上一个插件不会把另一个插件的登记一起带走", async () => {
    const { app } = await mounted({ language: "zh" }, [
      registryPlugin,
      {
        id: "other-plugin",
        install(app) {
          app.translator.register({ zh: { [SENTENCE]: "另一句插件文案的中文" } });
        },
      },
    ]);

    await app.unuse("other-plugin");
    expect(app.translator.t(SENTENCE)).toBe(PLUGIN_TRANSLATION);
    expect(app.translator.t(OTHER_SENTENCE)).toBe(OTHER_SENTENCE);
  });
});
