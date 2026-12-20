import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { testSeed } from "../../../test/bed.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { pathsFor } from "../../host/paths.js";
import { App, type AppDeps } from "../../app/App.js";
import { en } from "./en.js";

const SENTENCE = "用哪种方式交接？";

async function mounted(
  document: Record<string, unknown> = {},
): Promise<{ app: App; write: (next: Record<string, unknown>) => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "agents-translator-"));

  let settingsText = settingsOf(document);

  const deps: AppDeps = {
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    settings: {
      read: async () => settingsText,
      write: async () => {},
    },
    paths: { ...pathsFor(root), homeDir: root },
    seed: testSeed(),
  };

  const app = new App(deps);
  await app.settings.load();

  return {
    app,
    write: async (next) => {
      settingsText = settingsOf(next);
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
