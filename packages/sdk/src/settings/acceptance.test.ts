/**
 * 设置这一域在一台真根上的验收（`TRD.md` §18、施工单第一期那六条判据）：装与不装某一颗、写一格、
 * 坏文件、写口拒、以及 `config.get` / `config.update` 那两条过渡过程。
 *
 * 判据为什么是这几条：它们各自对应一条会静默错掉的事 —— 不装那一颗还读得到它那格（「不装就没有这一格」
 * 落空）、写一格动了别处（用户手写的注释没了）、坏文件把宿主拦在门外（产品起不来）、坏着还能写
 * （替它猜结构）、写坏的值被收下（改完不生效而界面说改了）。
 *
 * 台面是一台真 `App`（真的设置域、真的登记表、真的过程实现），两份文件走内存读写口：`settings.json`
 * 那一份是这一条的主角（逐字节比），`config.json` 只是一个基座。
 */
import { rm } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import type { Plugin } from "../app/Plugin.js";
import type { ConfigFile } from "../config/Config.js";
import { coreHandlers } from "../link/coreProcedures.js";
import { listEndpoints, listImageModels, listModels } from "../models/catalog.js";
import { autoRefresh } from "../plugins/auto-refresh/index.js";
import { settingsHandlers } from "./procedures.js";
import type { SettingsFile } from "./Settings.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../test/bed.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

/** 那一份文本落在内存里，`writes` 记着写下去过几次（一次一笔） */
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

/**
 * 一台根：这一代写下的 `config.json`（`version` 那一格必须有）+ 一份 `settings.json` 的文本。
 *
 * `plugins` 是这一条用例要装的那几颗 —— 装与不装正是其中一条判据。
 */
async function testbed(
  settingsText: string,
  plugins: readonly Plugin[] = [],
  configDocument: Record<string, unknown> = { version: 2 },
): Promise<Testbed> {
  const root = await tempDir("agents-settings-");
  const paths = pathsUnder(root);

  const warnings: string[] = [];
  const errors: string[] = [];
  const settings = textFile(settingsText);
  const config: ConfigFile = {
    read: async () => JSON.parse(JSON.stringify(configDocument)) as unknown,
    write: async () => {},
  };
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config,
    settings: settings.file,
    paths,
    log: { warn: (line) => warnings.push(line), error: (line) => errors.push(line) },
    seed: testSeed(),
  });
  // 第二期 2a 之后端点 / 模型 / 图片模型的清单是「出厂 + 库里那几条」合成的（`TRD.md` §18.6）：
  // 台面写在 `config.json` 里那三条搬进库（只挪数据位置）
  seedCatalog(app, configDocument);
  for (const plugin of plugins) app.install(plugin);
  await app.start();
  opened.push({ root, app });
  return { app, settingsWrite: settings.writes, warnings, errors };
}

describe("设置这一域装进一台真根", () => {
  it("settings.get：核心那十格都在，带上五样与现在的值", async () => {
    const { app } = await testbed("");
    const { settings } = await settingsHandlers(app)["settings.get"](undefined, { app });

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
    ]);
    // 没改过：值就是登记里那个默认（出厂那一份）
    const language = settings.find((row) => row.key === "language");
    expect(language).toEqual({
      key: "language",
      type: "string",
      values: ["en", "zh"],
      default: "en",
      label: "宿主自己说的每一句话用哪一种语言",
      value: "en",
    });
    expect(app.settings.read<string>("language")).toBe("en");
  });

  it("settings.get：数字那一格带着它的范围上线（`maxToolOutput` 有 `{ min: 1 }`，一列里挑的那种没有）", async () => {
    const { app } = await testbed("");
    const { settings } = await settingsHandlers(app)["settings.get"](undefined, { app });

    const maxToolOutput = settings.find((row) => row.key === "maxToolOutput");
    expect(maxToolOutput?.range).toEqual({ min: 1 });
    // 取值集合那一格（`language`）不是范围，它只有 `values`
    const language = settings.find((row) => row.key === "language");
    expect(language?.range).toBeUndefined();
    expect(language?.values).toEqual(["en", "zh"]);
  });

  it("settings.get：默认项那五格带着 `choices`（候选从哪一张清单来），别的格没有", async () => {
    const { app } = await testbed("");
    const { settings } = await settingsHandlers(app)["settings.get"](undefined, { app });

    const choicesOf = (key: string) => settings.find((row) => row.key === key)?.choices;
    expect(choicesOf("defaultAgent")).toBe("agents");
    expect(choicesOf("defaultModel")).toBe("models");
    expect(choicesOf("defaultMigrationModel")).toBe("models");
    expect(choicesOf("namingModel")).toBe("models");
    expect(choicesOf("defaultImageModel")).toBe("imageModels");
    // 不是「指着一份已有实体」的那几格没有它（语言是一列里挑一个，走 `values`）
    expect(choicesOf("language")).toBeUndefined();
    expect(choicesOf("maxToolOutput")).toBeUndefined();
  });

  it("不装 auto-refresh：它那一格不在表里；文件里写了它 → 被点名成未知键（一次）", async () => {
    const { app, warnings } = await testbed('{\n  "autoRefreshTools": "off"\n}\n');
    const { settings } = await settingsHandlers(app)["settings.get"](undefined, { app });

    expect(settings.some((row) => row.key === "autoRefreshTools")).toBe(false);
    expect(() => app.settings.read("autoRefreshTools")).toThrow(/没有主人/);
    expect(warnings.filter((line) => line.includes("autoRefreshTools"))).toHaveLength(1);
    expect(warnings[0]).toContain("unknown field, ignored");
  });

  it("装了 auto-refresh：那一格在表里，默认是出厂那一档；文件里的值生效", async () => {
    const { app } = await testbed('{\n  "autoRefreshTools": "off"\n}\n', [autoRefresh]);
    const { settings } = await settingsHandlers(app)["settings.get"](undefined, { app });

    const row = settings.find((one) => one.key === "autoRefreshTools");
    expect(row?.value).toBe("off");
    expect(row?.default).toBe("inner-loop-start");
    expect(row?.values).toEqual(["inner-loop-start", "outer-loop-start", "off"]);
  });

  it("settings.set 改一格：文件里只多那一行（注释、尾逗号原样），下一瞬就读得到新值", async () => {
    const text = '{\n  // 用户写的注释\n  "autoTitle": false,\n}\n';
    const { app, settingsWrite } = await testbed(text);
    const handlers = settingsHandlers(app);

    const { settings } = await handlers["settings.set"]({ key: "language", value: "zh" }, { app });

    expect(settingsWrite).toHaveLength(1);
    expect(settingsWrite[0]).toBe(
      [
        "{",
        "  // 用户写的注释",
        '  "autoTitle": false,',
        '  "language": "zh",',
        "}",
        "",
      ].join("\n"),
    );
    expect(settings.find((row) => row.key === "language")?.value).toBe("zh");
    expect(app.settings.read<string>("language")).toBe("zh");
  });

  it("settings.set 给 null：恢复默认 = 从文件里删掉那一格，值回到登记里那个默认", async () => {
    const { app, settingsWrite } = await testbed('{\n  "language": "zh"\n}\n');
    const handlers = settingsHandlers(app);

    const { settings } = await handlers["settings.set"]({ key: "language", value: null }, { app });

    // 删掉那一行之后剩下的就是那对花括号（一份空的设置 = 一格都没改）
    expect(settingsWrite[0]).toBe("{\n}\n");
    expect(settings.find((row) => row.key === "language")?.value).toBe("en");
  });

  it("settings.set 收到不合登记的值：拒，说清哪一格、为什么不收，盘上一个字节没动", async () => {
    const text = '{\n  "autoTitle": false\n}\n';
    const { app, settingsWrite } = await testbed(text);

    await expect(
      settingsHandlers(app)["settings.set"]({ key: "language", value: "fr" }, { app }),
    ).rejects.toThrow(/language.*只能收 en、zh 之一/);
    await expect(
      settingsHandlers(app)["settings.set"]({ key: "maxToolOutput", value: "many" }, { app }),
    ).rejects.toThrow(/maxToolOutput.*得是一个数/);
    // 数字那一格有范围（`SettingEntry.range`）：零与负数不是这一格能收的数
    await expect(
      settingsHandlers(app)["settings.set"]({ key: "maxToolOutput", value: 0 }, { app }),
    ).rejects.toThrow(/maxToolOutput.*不小于 1/);
    await expect(
      settingsHandlers(app)["settings.set"]({ key: "maxToolOutput", value: -5 }, { app }),
    ).rejects.toThrow(/maxToolOutput.*不小于 1/);
    expect(settingsWrite).toEqual([]);
  });
});

describe("坏文件", () => {
  const broken = '{\n  "language": "zh",\n  "autoTitle": oops\n}\n';

  it("语法不成立：产品照常起得来（按默认跑）、点名文件与错处、文件一个字节不改", async () => {
    const { app, errors, settingsWrite } = await testbed(broken);

    // 起得来：十格都在，值全是登记里的默认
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
      settingsHandlers(app)["settings.set"]({ key: "language", value: "en" }, { app }),
    ).rejects.toMatchObject({ category: "invalid-params", code: "config-unreadable" });
    await expect(
      settingsHandlers(app)["settings.set"]({ key: "language", value: "en" }, { app }),
    ).rejects.toThrow(errors[0] ?? "");
    expect(settingsWrite).toEqual([]);
  }, 30_000);
});

describe("`config.get` 只交清单；偏好走 `settings.get`", () => {
  it("`config.get` 交回的就是 `config.json` 那一份：不把设置里那几格摊上来", async () => {
    // config.json 里写着 language: "en"（那是它的旧位置，现在没人读）；settings.json 里写着 zh
    const { app } = await testbed('{\n  "language": "zh"\n}\n', [], {
      version: 2,
      language: "en",
      autoTitle: true,
    });

    const config = (await coreHandlers(app)["config.get"](undefined, { app })).config;
    // `config.get` 交回的是 `config.json` 那一份加上三份合成出来的清单（第二期 2a 起；偏好那几格不在
    // 里头 —— 它们是 `settings.get` 的事）
    expect(config).toEqual({
      ...app.config.read(),
      endpoints: [...listEndpoints(app)],
      models: [...listModels(app)],
      imageModels: [...listImageModels(app)],
    });
    // 偏好那一格的真值在设置里，`config.get` 不替它转手
    expect(app.settings.read<string>("language")).toBe("zh");
  });

  it("删一条模型：指着它的默认项跟着清，而那一格清的是设置（不是 config.json 的旧位置）", async () => {
    const { app, settingsWrite } = await testbed('{\n  "defaultModel": "m"\n}\n', [], {
      version: 2,
      endpoints: [{ id: "ep", name: "EP", apiKey: "", baseUrl: "http://127.0.0.1:1/v1", description: "" }],
      models: [{ id: "m", endpointId: "ep", modelName: "m", vision: false, tools: true }],
    });

    await coreHandlers(app)["config.models.delete"]({ id: "m" }, { app });

    expect(settingsWrite).toHaveLength(1);
    expect(settingsWrite[0]).toBe("{\n}\n");
    expect(app.settings.read<string | null>("defaultModel")).toBeNull();
  });
});

describe("五格默认项的引用校验（`TRD.md` §18.4）", () => {
  it("指着一个不在的模型 / 图片模型 / 助手定义：拒（说清是哪一格），设置一个字没写", async () => {
    const { app, settingsWrite } = await testbed("", [], {
      version: 2,
      endpoints: [{ id: "ep", name: "EP", apiKey: "", baseUrl: "http://127.0.0.1:1/v1", description: "" }],
      models: [{ id: "m", endpointId: "ep", modelName: "m", vision: false, tools: true }],
      imageModels: [{ id: "img", endpointId: "ep", modelName: "img" }],
    });
    const handlers = settingsHandlers(app);

    await expect(
      handlers["settings.set"]({ key: "defaultModel", value: "nope" }, { app }),
    ).rejects.toMatchObject({ category: "invalid-params", code: "default-model-missing" });
    await expect(
      handlers["settings.set"]({ key: "namingModel", value: "nope" }, { app }),
    ).rejects.toMatchObject({ code: "default-model-missing" });
    await expect(
      handlers["settings.set"]({ key: "defaultMigrationModel", value: "nope" }, { app }),
    ).rejects.toMatchObject({ code: "default-model-missing" });
    await expect(
      handlers["settings.set"]({ key: "defaultImageModel", value: "nope" }, { app }),
    ).rejects.toMatchObject({ code: "default-image-model-missing" });
    await expect(
      handlers["settings.set"]({ key: "defaultAgent", value: "nope" }, { app }),
    ).rejects.toMatchObject({ code: "default-agent-missing" });
    expect(settingsWrite).toEqual([]);

    // 指着真有的那一条：照写（引用校验只拦「指不到」）
    await handlers["settings.set"]({ key: "defaultModel", value: "m" }, { app });
    expect(app.settings.read<string | null>("defaultModel")).toBe("m");
  });

  it("清空（`null`）不校验：清空之后没有指向，也就没有指错", async () => {
    const { app } = await testbed('{\n  "defaultModel": "m"\n}\n');
    await settingsHandlers(app)["settings.set"]({ key: "defaultModel", value: null }, { app });

    expect(app.settings.read<string | null>("defaultModel")).toBeNull();
  });
});
