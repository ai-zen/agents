/**
 * 文案域那一格（`app.translator`）唯一必须钉住的性质：**它不是快照**。
 *
 * 这一域唯一会犯的错就是「语言存成一次性的」：构造时读一次 `settings.language`，之后一个字都不变，
 * 用户改完配置要到重启才看得见。用例因此不直接调 `createTranslator`（那等于测一个替身），而是造一台
 * 真的根、让配置真读一遍盘，再改、再读一遍 —— 判的是「下一句就换语言」这件事本身。
 *
 * 句子取 `en.ts` 里已有的两条（这一份用例不新增文案：词典的键就是产生点那一句原文）。
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { testSeed } from "../../../test/bed.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { pathsFor } from "../../host/paths.js";
import { App, type AppDeps } from "../App.js";
import { en } from "./en.js";

/** 一条已经收在英文词典里的句子：键就是产生处那一句原文 */
const SENTENCE = "用哪种方式交接？";

/**
 * 一台真的根 + 一个「盘上那一份配置」的可写把手：`setDocument` 改的就是下一次 `reload()` 读到的
 * 那一份（配置域照它自己的规矩现读，用例不改它的内部字段）。
 */
async function mounted(
  document: Record<string, unknown> = {},
): Promise<{ app: App; write: (next: Record<string, unknown>) => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "agents-translator-"));
  // 盘上那一份 `config.json` 是这个用例手写的一份：这一代写下的每一份都带 `"version": 2`
  // （`app/generation.ts`），少那一格会被拒读 —— 这里就是「盘上怎么写」那一侧
  let current = { version: 2, ...document };
  // 语言是设置（`TRD.md` §18.3）：它住在 `settings.json` 那一份里，读盘走 `app.settings.load()`
  let settingsText = settingsOf(document);

  const deps: AppDeps = {
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: {
      read: async () => current,
      write: async () => {},
    },
    settings: {
      read: async () => settingsText,
      write: async () => {},
    },
    paths: { ...pathsFor(root), homeDir: root },
    seed: testSeed(),
  };

  const app = new App(deps);
  await app.settings.load();
  await app.config.reload();

  return {
    app,
    write: async (next) => {
      current = { version: 2, ...next };
      settingsText = settingsOf(next);
      await app.settings.load();
      await app.config.reload();
    },
  };
}

/** 这一份用例只写语言那一格；别的格不在这一份里（读到的是登记里的默认） */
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
