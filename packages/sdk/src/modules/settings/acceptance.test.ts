import { rm } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { modelsController } from "../models/controller.js";
import { autoRefresh } from "../../plugins/auto-refresh/index.js";
import { settingsController } from "./controller.js";
import type { SettingsFile } from "./Settings.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../../test/bed.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

function textFile(initial: string): { readonly file: SettingsFile; readonly writes: string[] } {
  let onDisk = initial;
  const writes: string[] = [];
  return {
    writes,
    file: {
      read: async () => onDisk,
      write: async (next: string) => {
        onDisk = next;
        writes.push(next);
      },
    },
  };
}

interface Testbed {
  readonly app: App;
  readonly settingsWrite: string[];
  readonly warnings: string[];
  readonly errors: string[];
}

async function testbed(
  settingsText: string,
  plugins: readonly Plugin[] = [],
  catalog: Record<string, unknown> = {},
): Promise<Testbed> {
  const root = await tempDir("agents-settings-");
  const paths = pathsUnder(root);

  const warnings: string[] = [];
  const errors: string[] = [];
  const settings = textFile(settingsText);
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    settings: settings.file,
    paths,
    log: { warn: (line) => warnings.push(line), error: (line) => errors.push(line) },
    seed: testSeed(),
  });

  seedCatalog(app, catalog);
  for (const plugin of plugins) app.install(plugin);
  await app.start();
  opened.push({ root, app });
  return { app, settingsWrite: settings.writes, warnings, errors };
}

describe("设置这一域装进一台真根", () => {
  it("settings.get：核心那十一格都在，带上五样与现在的值", async () => {
    const { app } = await testbed("");
    const { settings } = await settingsController["settings.get"].call(undefined, { app });

    const keys = settings.map((row) => row.key);
    expect(keys).toEqual([
      "language",
      "autoTitle",
      "maxToolOutput",
      "abortedMessageStrategy",
      "abortedToolRoundStrategy",
      "defaultAgent",
      "defaultModel",
      "defaultMigrationModel",
      "defaultImageModel",
      "namingModel",
      "viewMode",
    ]);

    const language = settings.find((row) => row.key === "language");
    expect(language).toEqual({
      key: "language",
      type: "string",
      values: ["en", "zh"],
      default: "en",
      label: "宿主自己说的每一句话用哪一种语言",
      value: "en",
      layer: "default",
    });
    expect(app.settings.read<string>("language")).toBe("en");
    const viewMode = settings.find((row) => row.key === "viewMode");
    expect(viewMode).toEqual({
      key: "viewMode",
      type: "string",
      values: ["detailed", "brief"],
      default: "detailed",
      label: "终端里回答的显示档位（详细 / 简洁）",
      value: "detailed",
      layer: "default",
    });
  });

  it("settings.get：数字那一格带着它的范围上线（`maxToolOutput` 有 `{ min: 1 }`，一列里挑的那种没有）", async () => {
    const { app } = await testbed("");
    const { settings } = await settingsController["settings.get"].call(undefined, { app });

    const maxToolOutput = settings.find((row) => row.key === "maxToolOutput");
    expect(maxToolOutput?.range).toEqual({ min: 1 });

    const language = settings.find((row) => row.key === "language");
    expect(language?.range).toBeUndefined();
    expect(language?.values).toEqual(["en", "zh"]);
  });

  it("settings.get：默认项那五格带着 `choices`（候选从哪一张清单来），别的格没有", async () => {
    const { app } = await testbed("");
    const { settings } = await settingsController["settings.get"].call(undefined, { app });

    const choicesOf = (key: string) => settings.find((row) => row.key === key)?.choices;
    expect(choicesOf("defaultAgent")).toBe("agents");
    expect(choicesOf("defaultModel")).toBe("models");
    expect(choicesOf("defaultMigrationModel")).toBe("models");
    expect(choicesOf("namingModel")).toBe("models");
    expect(choicesOf("defaultImageModel")).toBe("imageModels");

    expect(choicesOf("language")).toBeUndefined();
    expect(choicesOf("maxToolOutput")).toBeUndefined();
  });

  it("不装 auto-refresh：它那一格不在表里；文件里写了它 → 被点名成未知键（一次）", async () => {
    const { app, warnings } = await testbed('{\n  "autoRefreshTools": "off"\n}\n');
    const { settings } = await settingsController["settings.get"].call(undefined, { app });

    expect(settings.some((row) => row.key === "autoRefreshTools")).toBe(false);
    expect(() => app.settings.read("autoRefreshTools")).toThrow(/没有主人/);
    expect(warnings.filter((line) => line.includes("autoRefreshTools"))).toHaveLength(1);
    expect(warnings[0]).toContain("unknown field, ignored");
  });

  it("装了 auto-refresh：那一格在表里，默认是出厂那一档；文件里的值生效", async () => {
    const { app } = await testbed('{\n  "autoRefreshTools": "off"\n}\n', [autoRefresh]);
    const { settings } = await settingsController["settings.get"].call(undefined, { app });

    const row = settings.find((one) => one.key === "autoRefreshTools");
    expect(row?.value).toBe("off");
    expect(row?.default).toBe("inner-loop-start");
    expect(row?.values).toEqual(["inner-loop-start", "outer-loop-start", "off"]);
  });

  it("settings.set 改一格：文件里只多那一行（注释、尾逗号原样），下一瞬就读得到新值", async () => {
    const text = '{\n  // 用户写的注释\n  "autoTitle": false,\n}\n';
    const { app, settingsWrite } = await testbed(text);
    const handlers = settingsController;

    const { settings } = await handlers["settings.set"].call(
      { key: "language", value: "zh" },
      { app },
    );

    expect(settingsWrite).toHaveLength(1);
    expect(settingsWrite[0]).toBe(
      ["{", "  // 用户写的注释", '  "autoTitle": false,', '  "language": "zh",', "}", ""].join(
        "\n",
      ),
    );
    expect(settings.find((row) => row.key === "language")?.value).toBe("zh");
    expect(app.settings.read<string>("language")).toBe("zh");
  });

  it("settings.set 给 null：恢复默认 = 从文件里删掉那一格，值回到登记里那个默认", async () => {
    const { app, settingsWrite } = await testbed('{\n  "language": "zh"\n}\n');
    const handlers = settingsController;

    const { settings } = await handlers["settings.set"].call(
      { key: "language", value: null },
      { app },
    );

    expect(settingsWrite[0]).toBe("{\n}\n");
    expect(settings.find((row) => row.key === "language")?.value).toBe("en");
  });

  it("settings.set 收到不合登记的值：拒，说清哪一格、为什么不收，盘上一个字节没动", async () => {
    const text = '{\n  "autoTitle": false\n}\n';
    const { app, settingsWrite } = await testbed(text);

    await expect(
      settingsController["settings.set"].call({ key: "language", value: "fr" }, { app }),
    ).rejects.toThrow(/language.*只能收 en、zh 之一/);
    await expect(
      settingsController["settings.set"].call({ key: "maxToolOutput", value: "many" }, { app }),
    ).rejects.toThrow(/maxToolOutput.*得是一个数/);

    await expect(
      settingsController["settings.set"].call({ key: "maxToolOutput", value: 0 }, { app }),
    ).rejects.toThrow(/maxToolOutput.*不小于 1/);
    await expect(
      settingsController["settings.set"].call({ key: "maxToolOutput", value: -5 }, { app }),
    ).rejects.toThrow(/maxToolOutput.*不小于 1/);
    expect(settingsWrite).toEqual([]);
  });
});

describe("坏文件", () => {
  const broken = '{\n  "language": "zh",\n  "autoTitle": oops\n}\n';

  it("语法不成立：产品照常起得来（按默认跑）、点名文件与错处、文件一个字节不改", async () => {
    const { app, errors, settingsWrite } = await testbed(broken);

    expect(app.settings.read<string>("language")).toBe("en");
    expect(app.settings.read<boolean>("autoTitle")).toBe(true);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("settings.json");
    expect(errors[0]).toContain("line 3");
    expect(settingsWrite).toEqual([]);
  }, 30_000);

  it("坏着的时候去写一格：拒，句子点同一个文件、同一个错", async () => {
    const { app, errors, settingsWrite } = await testbed(broken);

    await expect(
      settingsController["settings.set"].call({ key: "language", value: "en" }, { app }),
    ).rejects.toMatchObject({ category: "invalid-params", code: "config-unreadable" });
    await expect(
      settingsController["settings.set"].call({ key: "language", value: "en" }, { app }),
    ).rejects.toThrow(errors[0] ?? "");
    expect(settingsWrite).toEqual([]);
  }, 30_000);
});

describe("删一条模型：指着它的默认项跟着清（清的是设置那一份）", () => {
  it("`models.text.delete` 之后，设置里那一格被删掉、读到的是登记里的默认", async () => {
    const { app, settingsWrite } = await testbed('{\n  "defaultModel": "m"\n}\n', [], {
      endpoints: [
        { id: "ep", name: "EP", apiKey: "", baseUrl: "http://127.0.0.1:1/v1", description: "" },
      ],
      models: [{ id: "m", endpointId: "ep", modelName: "m", vision: false }],
    });

    await modelsController["models.text.delete"].call({ id: "m" }, { app });

    expect(settingsWrite).toHaveLength(1);
    expect(settingsWrite[0]).toBe("{\n}\n");
    expect(app.settings.read<string | null>("defaultModel")).toBeNull();
  });
});

describe("五格默认项的引用校验", () => {
  it("指着一个不在的模型 / 图片模型 / 助手定义：拒（说清是哪一格），设置一个字没写", async () => {
    const { app, settingsWrite } = await testbed("", [], {
      endpoints: [
        { id: "ep", name: "EP", apiKey: "", baseUrl: "http://127.0.0.1:1/v1", description: "" },
      ],
      models: [{ id: "m", endpointId: "ep", modelName: "m", vision: false }],
      imageModels: [{ id: "img", endpointId: "ep", modelName: "img" }],
    });
    const handlers = settingsController;

    await expect(
      handlers["settings.set"].call({ key: "defaultModel", value: "nope" }, { app }),
    ).rejects.toMatchObject({ category: "invalid-params", code: "default-model-missing" });
    await expect(
      handlers["settings.set"].call({ key: "namingModel", value: "nope" }, { app }),
    ).rejects.toMatchObject({ code: "default-model-missing" });
    await expect(
      handlers["settings.set"].call({ key: "defaultMigrationModel", value: "nope" }, { app }),
    ).rejects.toMatchObject({ code: "default-model-missing" });
    await expect(
      handlers["settings.set"].call({ key: "defaultImageModel", value: "nope" }, { app }),
    ).rejects.toMatchObject({ code: "default-image-model-missing" });
    await expect(
      handlers["settings.set"].call({ key: "defaultAgent", value: "nope" }, { app }),
    ).rejects.toMatchObject({ code: "default-agent-missing" });
    expect(settingsWrite).toEqual([]);

    await handlers["settings.set"].call({ key: "defaultModel", value: "m" }, { app });
    expect(app.settings.read<string | null>("defaultModel")).toBe("m");
  });

  it("清空（`null`）不校验：清空之后没有指向，也就没有指错", async () => {
    const { app } = await testbed('{\n  "defaultModel": "m"\n}\n');
    await settingsController["settings.set"].call({ key: "defaultModel", value: null }, { app });

    expect(app.settings.read<string | null>("defaultModel")).toBeNull();
  });
});
