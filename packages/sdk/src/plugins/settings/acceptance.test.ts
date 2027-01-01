import { readFile, rm } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { AutoRefreshPlugin } from "../auto-refresh/index.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

interface Testbed {
  readonly app: App;
  readonly settingsFile: string;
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
  await writeSettings(paths, settingsText);
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    log: {
      info: (line) => warnings.push(line),
      warn: (line) => warnings.push(line),
      error: (line) => errors.push(line),
    },
    seed: testSeed(),
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));

  await seedCatalog(paths, catalog);
  for (const plugin of plugins) app.use(plugin);
  await app.start();
  opened.push({ root, app });
  return { app, settingsFile: paths.settingsFile, warnings, errors };
}

describe("设置这一域装进一台真根", () => {
  it("settings.get：核心十三格都在，带上五样与现在的值", async () => {
    const { app } = await testbed("");
    const settings = await app.settings.rowsOf();

    const keys = settings.map((row) => row.key);
    expect(keys).toEqual([
      "language",
      "auto_title",
      "max_tool_output",
      "aborted_strategy",
      "default_agent",
      "default_model",
      "default_migration_model",
      "default_image_model",
      "naming_model",
      "view_mode",
      "bell_on_idle",
      "child_reclaim_minutes",
      "attend_silences_reply",
    ]);

    const language = settings.find((row) => row.key === "language");
    expect(language).toEqual({
      key: "language",
      type: "string",
      values: ["en", "zh"],
      default: "en",
      title: "Language",
      label: "The language of the host's own output",
      value: "en",
      layer: "default",
    });
    expect(app.settings.read<string>("language")).toBe("en");
    const view_mode = settings.find((row) => row.key === "view_mode");
    expect(view_mode).toEqual({
      key: "view_mode",
      type: "string",
      values: ["detailed", "brief"],
      default: "detailed",
      title: "View mode",
      label: "How much detail the terminal shows for a reply (detailed / brief)",
      value: "detailed",
      layer: "default",
    });
    const bell_on_idle = settings.find((row) => row.key === "bell_on_idle");
    expect(bell_on_idle).toEqual({
      key: "bell_on_idle",
      type: "boolean",
      default: true,
      title: "Idle bell",
      label:
        "Ring the terminal bell when a round ends or an answer is needed, if no key has been pressed for ten seconds",
      value: true,
      layer: "default",
    });
    expect(settings.find((row) => row.key === "child_reclaim_minutes")).toEqual({
      key: "child_reclaim_minutes",
      type: "number",
      range: { min: 0 },
      default: 10,
      title: "Child session reclaim",
      label:
        "How many idle minutes a leaf session of a non-root branch gets before its agent is stopped in memory only (records and history are kept); 0 disables reclaim",
      value: 10,
      layer: "default",
    });
    expect(settings.find((row) => row.key === "attend_silences_reply")).toEqual({
      key: "attend_silences_reply",
      type: "boolean",
      default: true,
      title: "Silence replies while attended",
      label:
        "Whether viewing a child session (attending it) suppresses its automatic answer back to the parent session",
      value: true,
      layer: "default",
    });
  });

  it("settings.get：`label` 跟着当前语言走，中英各一份", async () => {
    const { app } = await testbed("");

    const english = await app.settings.rowsOf();
    expect(english.find((row) => row.key === "auto_title")?.label).toBe(
      "Whether a new session is given a name automatically after the first reply",
    );
    expect(english.find((row) => row.key === "auto_title")?.title).toBe("Automatic naming");

    await app.settings.write("language", "zh");
    const chinese = await app.settings.rowsOf();
    expect(chinese.find((row) => row.key === "auto_title")?.label).toBe(
      "新会话首次回复后是否自动生成会话名称",
    );
    expect(chinese.find((row) => row.key === "auto_title")?.title).toBe("自动命名");
    expect(chinese.find((row) => row.key === "language")?.label).toBe("宿主输出内容使用的语言");
  });

  it("settings.get：数字那一格带着它的范围上线（`max_tool_output` 有 `{ min: 1 }`，一列里挑的那种没有）", async () => {
    const { app } = await testbed("");
    const settings = await app.settings.rowsOf();

    const max_tool_output = settings.find((row) => row.key === "max_tool_output");
    expect(max_tool_output?.range).toEqual({ min: 1 });

    const language = settings.find((row) => row.key === "language");
    expect(language?.range).toBeUndefined();
    expect(language?.values).toEqual(["en", "zh"]);
  });

  it("settings.get：默认项那五格带着 `choices`（候选从哪一张清单来），别的格没有", async () => {
    const { app } = await testbed("");
    const settings = await app.settings.rowsOf();

    const choicesOf = (key: string) => settings.find((row) => row.key === key)?.choices;
    expect(choicesOf("default_agent")).toBe("agents");
    expect(choicesOf("default_model")).toBe("models");
    expect(choicesOf("default_migration_model")).toBe("models");
    expect(choicesOf("naming_model")).toBe("models");
    expect(choicesOf("default_image_model")).toBe("image_models");

    expect(choicesOf("language")).toBeUndefined();
    expect(choicesOf("max_tool_output")).toBeUndefined();
  });

  it("不装 auto-refresh：它那一格不在表里；文件里写了它 → 被点名成未知键（一次）", async () => {
    const { app, warnings } = await testbed('{\n  "autoRefreshTools": "off"\n}\n');
    const settings = await app.settings.rowsOf();

    expect(settings.some((row) => row.key === "autoRefreshTools")).toBe(false);
    expect(() => app.settings.read("autoRefreshTools")).toThrow(/is not registered/);
    expect(warnings.filter((line) => line.includes("autoRefreshTools"))).toHaveLength(1);
    expect(warnings[0]).toContain("unknown field, ignored");
  });

  it("装了 auto-refresh：那一格在表里，默认是出厂那一档；文件里的值生效", async () => {
    const { app } = await testbed('{\n  "autoRefreshTools": "off"\n}\n', [new AutoRefreshPlugin()]);
    const settings = await app.settings.rowsOf();

    const row = settings.find((one) => one.key === "autoRefreshTools");
    expect(row?.value).toBe("off");
    expect(row?.default).toBe("inner-loop-start");
    expect(row?.values).toEqual(["inner-loop-start", "outer-loop-start", "off"]);
  });

  it("settings.set 改一格：文件里只多那一行（注释、尾逗号原样），下一瞬就读得到新值", async () => {
    const text = '{\n  // 用户写的注释\n  "auto_title": false,\n}\n';
    const { app, settingsFile } = await testbed(text);
    const settings = await app.settings.write({ key: "language", value: "zh" });

    expect(await readFile(settingsFile, "utf-8")).toBe(
      ["{", "  // 用户写的注释", '  "auto_title": false,', '  "language": "zh",', "}", ""].join(
        "\n",
      ),
    );
    expect(settings.find((row) => row.key === "language")?.value).toBe("zh");
    expect(app.settings.read<string>("language")).toBe("zh");
  });

  it("settings.set 给 null：恢复默认 = 从文件里删掉那一格，值回到登记里那个默认", async () => {
    const { app, settingsFile } = await testbed('{\n  "language": "zh"\n}\n');
    const settings = await app.settings.write({ key: "language", value: null });

    expect(await readFile(settingsFile, "utf-8")).toBe("{\n}\n");
    expect(settings.find((row) => row.key === "language")?.value).toBe("en");
  });

  it("settings.set 收到不合登记的值：拒，说清哪一格、为什么不收，盘上一个字节没动", async () => {
    const text = '{\n  "auto_title": false\n}\n';
    const { app, settingsFile } = await testbed(text);

    await expect(app.settings.write({ key: "language", value: "fr" })).rejects.toThrow(
      /language.*must be one of en, zh/,
    );
    await expect(app.settings.write({ key: "max_tool_output", value: "many" })).rejects.toThrow(
      /max_tool_output.*must be a number of at least 1/,
    );

    await expect(app.settings.write({ key: "max_tool_output", value: 0 })).rejects.toThrow(
      /max_tool_output.*must be a number of at least 1/,
    );
    await expect(app.settings.write({ key: "max_tool_output", value: -5 })).rejects.toThrow(
      /max_tool_output.*must be a number of at least 1/,
    );
    expect(await readFile(settingsFile, "utf-8")).toBe(text);
  });
});

describe("坏文件", () => {
  const broken = '{\n  "language": "zh",\n  "auto_title": oops\n}\n';

  it("语法不成立：产品照常起得来（按默认跑）、点名文件与错处、文件一个字节不改", async () => {
    const { app, errors, settingsFile } = await testbed(broken);

    expect(app.settings.read<string>("language")).toBe("en");
    expect(app.settings.read<boolean>("auto_title")).toBe(true);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("settings.json");
    expect(errors[0]).toContain("line 3");
    expect(await readFile(settingsFile, "utf-8")).toBe(broken);
  }, 30_000);

  it("坏着的时候去写一格：拒，句子点同一个文件、同一个错", async () => {
    const { app, errors, settingsFile } = await testbed(broken);

    await expect(app.settings.write({ key: "language", value: "en" })).rejects.toMatchObject({
      category: "invalid-params",
      code: "config-unreadable",
    });
    await expect(app.settings.write({ key: "language", value: "en" })).rejects.toThrow(
      errors[0] ?? "",
    );
    expect(await readFile(settingsFile, "utf-8")).toBe(broken);
  }, 30_000);
});

describe("删一条模型：指着它的默认项跟着清（清的是设置那一份）", () => {
  it("`models.text_models.delete` 之后，设置里那一格被删掉、读到的是登记里的默认", async () => {
    const { app, settingsFile } = await testbed('{\n  "default_model": "m"\n}\n', [], {
      endpoints: [
        { id: "ep", name: "EP", api_key: "", base_url: "http://127.0.0.1:1/v1", description: "" },
      ],
      text_models: [{ id: "m", endpoint_id: "ep", model_name: "m", vision: false }],
    });

    await app.models.removeTextModel("m");

    expect(await readFile(settingsFile, "utf-8")).toBe("{\n}\n");
    expect(app.settings.read<string | null>("default_model")).toBeNull();
  });
});

describe("五格默认项的引用校验", () => {
  it("指着一个不在的模型 / 图片模型 / 助手定义：拒（说清是哪一格），设置一个字没写", async () => {
    const { app, settingsFile } = await testbed("", [], {
      endpoints: [
        { id: "ep", name: "EP", api_key: "", base_url: "http://127.0.0.1:1/v1", description: "" },
      ],
      text_models: [{ id: "m", endpoint_id: "ep", model_name: "m", vision: false }],
      image_models: [{ id: "img", endpoint_id: "ep", model_name: "img" }],
    });
    await expect(app.settings.write({ key: "default_model", value: "nope" })).rejects.toMatchObject(
      {
        category: "invalid-params",
        code: "default-model-missing",
      },
    );
    await expect(app.settings.write({ key: "naming_model", value: "nope" })).rejects.toMatchObject({
      code: "default-model-missing",
    });
    await expect(
      app.settings.write({ key: "default_migration_model", value: "nope" }),
    ).rejects.toMatchObject({ code: "default-model-missing" });
    await expect(
      app.settings.write({ key: "default_image_model", value: "nope" }),
    ).rejects.toMatchObject({ code: "default-image-model-missing" });
    await expect(app.settings.write({ key: "default_agent", value: "nope" })).rejects.toMatchObject(
      {
        code: "default-agent-missing",
      },
    );
    expect(await readFile(settingsFile, "utf-8")).toBe("");

    await app.settings.write({ key: "default_model", value: "m" });
    expect(app.settings.read<string | null>("default_model")).toBe("m");
  });

  it("清空（`null`）不校验：清空之后没有指向，也就没有指错", async () => {
    const { app } = await testbed('{\n  "default_model": "m"\n}\n');
    await app.settings.write({ key: "default_model", value: null });

    expect(app.settings.read<string | null>("default_model")).toBeNull();
  });
});
