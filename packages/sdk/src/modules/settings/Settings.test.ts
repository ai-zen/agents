import { describe, expect, it } from "vitest";

import { Settings, type SettingsFile } from "./Settings.js";

function fileOf(text: string): { readonly file: SettingsFile; readonly writes: string[] } {
  let onDisk = text;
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

function settingsOn(
  text: string,
  warnings: string[] = [],
  errors: string[] = [],
): {
  settings: Settings;
  writes: string[];
} {
  const { file, writes } = fileOf(text);
  const settings = new Settings(file, "/data/settings.json", {
    warn: (line) => warnings.push(line),
    error: (line) => errors.push(line),
  });
  settings.register({ key: "autoTitle", type: "boolean", default: false, label: "自动起名" });
  settings.register({
    key: "language",
    type: "string",
    values: ["en", "zh"],
    default: "en",
    label: "语言",
  });
  return { settings, writes };
}

describe("内置设置对象", () => {
  it("没读过文件时读到的是登记里的默认值；问一格没登记的键当场抛", async () => {
    const { settings } = settingsOn("");
    expect(settings.read<boolean>("autoTitle")).toBe(false);
    expect(settings.read<string>("language")).toBe("en");
    expect(() => settings.read("nobodyRegisteredThis")).toThrow(/未注册/);
  });

  it("登记表交回的是五样加现在的值与它来自哪一层（界面照它长出来）", async () => {
    const { settings } = settingsOn('{\n  "language": "zh"\n}\n');
    await settings.load();
    expect(settings.rows()).toEqual([
      {
        key: "autoTitle",
        type: "boolean",
        default: false,
        label: "自动起名",
        value: false,
        layer: "default",
      },
      {
        key: "language",
        type: "string",
        values: ["en", "zh"],
        default: "en",
        label: "语言",
        value: "zh",
        layer: "user",
      },
    ]);
  });

  it("同一格登记两次：装配期就抛（一格只有一个主人）", () => {
    const { settings } = settingsOn("");
    expect(() =>
      settings.register({ key: "language", type: "string", default: "en", label: "语言" }),
    ).toThrow(/被重复注册/);
  });
});

describe("那一份 settings.json", () => {
  const text = ["{", "  // 用户自己写的一句注释", '  "language": "zh",', "}", ""].join("\n");

  it("文件不在（空串）：全是默认值，不是坏文件", async () => {
    const errors: string[] = [];
    const { settings } = settingsOn("", [], errors);
    await settings.load();
    expect(settings.read<string>("language")).toBe("en");
    expect(errors).toEqual([]);
  });

  it("写一格：文件里只多那一行，注释与尾逗号原样", async () => {
    const { settings, writes } = settingsOn(text);
    await settings.load();
    await settings.write("autoTitle", true);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toBe(
      [
        "{",
        "  // 用户自己写的一句注释",
        '  "language": "zh",',
        '  "autoTitle": true,',
        "}",
        "",
      ].join("\n"),
    );
    expect(settings.read<boolean>("autoTitle")).toBe(true);
  });

  it("改已有那一格：只换那个值那一段字节", async () => {
    const { settings, writes } = settingsOn(text);
    await settings.load();
    await settings.write("language", "en");
    expect(writes[0]).toBe(text.replace('"language": "zh"', '"language": "en"'));
  });

  it("恢复默认是把那一格从文件里删掉，不是写一个默认值进去", async () => {
    const { settings, writes } = settingsOn(text);
    await settings.load();
    await settings.reset("language");
    expect(writes[0]).toBe(["{", "  // 用户自己写的一句注释", "}", ""].join("\n"));

    expect(settings.read<string>("language")).toBe("en");
  });

  it("值不合登记：拒（invalid-params），说清哪一格、为什么不收，盘上不动", async () => {
    const { settings, writes } = settingsOn(text);
    await settings.load();
    await expect(settings.write("language", "fr")).rejects.toMatchObject({
      category: "invalid-params",
      code: "input-invalid",
    });
    await expect(settings.write("language", "fr")).rejects.toThrow(/language.*只能为 en、zh 之一/);
    await expect(settings.write("autoTitle", "yes")).rejects.toThrow(
      /autoTitle.*只能为 true 或 false/,
    );
    expect(writes).toEqual([]);
  });
});

describe("不认得的键与写坏的值", () => {
  it("未知键：不删、不改写，点名一句（同一个键只说一次），再写别的格它还在原文里", async () => {
    const warnings: string[] = [];
    const text = '{\n  "language": "zh",\n  "polInterval": 5000\n}\n';
    const { settings, writes } = settingsOn(text, warnings);
    await settings.load();
    settings.rows();
    expect(warnings).toEqual([
      'Cannot read polInterval of "/data/settings.json": unknown field, ignored',
    ]);

    await settings.load();
    await settings.write("autoTitle", true);
    expect(warnings).toHaveLength(1);
    expect(writes[0]).toContain('"polInterval": 5000');
  });

  it("某一格的值不合法：那一格按默认生效、点名是哪一格，别的格照旧", async () => {
    const warnings: string[] = [];
    const { settings } = settingsOn('{\n  "language": "fr",\n  "autoTitle": true\n}\n', warnings);
    await settings.load();
    expect(settings.read<string>("language")).toBe("en");
    expect(settings.read<boolean>("autoTitle")).toBe(true);
    expect(warnings).toEqual([
      'Cannot use language of "/data/settings.json": this setting must be one of en, zh, so its default is in force (wrote "fr")',
    ]);
  });
});

describe("坏文件", () => {
  const broken = '{\n  "language": "zh",\n  "autoTitle": oops\n}\n';

  it("语法不成立：按内置默认跑、点名文件与错处，文件一个字节不改", async () => {
    const errors: string[] = [];
    const { settings, writes } = settingsOn(broken, [], errors);
    await settings.load();
    expect(settings.read<string>("language")).toBe("en");
    expect(settings.read<boolean>("autoTitle")).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("/data/settings.json");
    expect(errors[0]).toContain("line 3");
    expect(writes).toEqual([]);
  });

  it("坏着的时候去写一格：拒，句子点同一个文件、同一个错", async () => {
    const errors: string[] = [];
    const { settings, writes } = settingsOn(broken, [], errors);
    await settings.load();
    const failure = settings.write("language", "en");
    await expect(failure).rejects.toMatchObject({
      category: "invalid-params",
      code: "config-unreadable",
    });
    await expect(settings.write("language", "en")).rejects.toThrow(errors[0] ?? "");
    expect(writes).toEqual([]);
  });
});
