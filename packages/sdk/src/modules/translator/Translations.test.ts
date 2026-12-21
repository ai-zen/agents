import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { testSeed, writeSettings } from "../../../test/bed.js";
import type { Plugin } from "../../app/Plugin.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { pathsFor } from "../../app/paths.js";
import { App, type AppDeps } from "../../app/App.js";
import { en } from "./en.js";

const SENTENCE = "请选择交接方式";

const PLUGIN_SENTENCE = "这条只是测试插件登记的那一句";

async function mounted(
  document: Record<string, unknown> = {},
  plugins: readonly Plugin[] = [],
  log: { warn: (line: string) => void } = { warn: () => {} },
): Promise<{ app: App; write: (next: Record<string, unknown>) => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "agents-translator-"));

  const paths = { ...pathsFor(root), homeDir: root };
  const deps: AppDeps = {
    paths,
    seed: testSeed(),
    log: { info: log.warn, warn: log.warn, error: log.warn },
  };

  await writeSettings(paths, settingsOf(document));
  const app = new App(deps);
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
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
  it("没配 `language` 就按登记里那个默认（出厂那一档 `en`）：整句换成英文", async () => {
    const { app } = await mounted();

    expect(app.translator.t(SENTENCE)).toBe(en[SENTENCE]);
  });

  it("改完 `settings.language` 之后下一句就换语言，改回来也是", async () => {
    const { app, write } = await mounted({ language: "zh" });
    expect(app.translator.t(SENTENCE)).toBe(SENTENCE);

    await write({ language: "en" });
    expect(app.translator.t(SENTENCE)).toBe(en[SENTENCE]);

    await write({ language: "zh" });
    expect(app.translator.t(SENTENCE)).toBe(SENTENCE);
  });

  it("通知域那一格是根上同一个函数：值不是抄来的", async () => {
    const { app } = await mounted();

    expect(app.notices.t).toBe(app.translator.t);
  });
});

describe("app.translator.register：插件登记自己的译文", () => {
  const registryPlugin: Plugin = {
    id: "translations-plugin",
    install(app) {
      app.translator.register({
        en: { [PLUGIN_SENTENCE]: "This sentence was registered by a plugin" },
        zh: { [PLUGIN_SENTENCE]: "这一句是插件登记的中文" },
      });
    },
  };

  it("英文界面下查到插件登记的英文；`zh` 表也能登记自己的写法", async () => {
    const { app, write } = await mounted({}, [registryPlugin]);

    expect(app.translator.t(PLUGIN_SENTENCE)).toBe("This sentence was registered by a plugin");

    await write({ language: "zh" });
    expect(app.translator.t(PLUGIN_SENTENCE)).toBe("这一句是插件登记的中文");
  });

  it("插件登记的译文压过内置 `en` 字典（先查登记，再查内置）", async () => {
    const { app } = await mounted({}, [
      {
        id: "override-plugin",
        install(app) {
          app.translator.register({ en: { [SENTENCE]: "Registered first" } });
        },
      },
    ]);

    expect(app.translator.t(SENTENCE)).toBe("Registered first");
  });

  it("卸载插件就把登记撤掉：回退到内置字典，再没得回退就用源串并 warn 一次", async () => {
    const warnings: string[] = [];
    const { app } = await mounted({}, [registryPlugin], { warn: (line) => warnings.push(line) });

    await app.unuse("translations-plugin");

    expect(app.translator.t(PLUGIN_SENTENCE)).toBe(PLUGIN_SENTENCE);
    expect(warnings.some((line) => line.includes(PLUGIN_SENTENCE))).toBe(true);
    expect(app.translator.t(SENTENCE)).toBe(en[SENTENCE]);
  });

  it("卸载上一个插件不会把另一个插件的登记一起带走", async () => {
    const { app } = await mounted({}, [
      registryPlugin,
      {
        id: "other-plugin",
        install(app) {
          app.translator.register({ en: { 另一句插件文案: "Another plugin sentence" } });
        },
      },
    ]);

    await app.unuse("other-plugin");
    expect(app.translator.t(PLUGIN_SENTENCE)).toBe("This sentence was registered by a plugin");
    expect(app.translator.t("另一句插件文案")).toBe("另一句插件文案");
  });
});
