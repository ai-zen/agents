/**
 * 设置对象与那一份 `settings.json`（`TRD.md` §18.1–18.5）：默认值只在登记那一处、写回只动那一格、
 * 坏文件按默认跑且文件不动、坏着的时候拒写。
 *
 * 判据为什么是这几条：它们逐条对应 `TRD.md` §18 的三条硬话 —— 「缺省只在登记这一处补」「未知键留着
 * 不动但说一句」「坏文件不动它也不恢复出厂」。这些事一旦写错都不报错：缺省写两处时用户读到的是这个
 * 数、跑的是那个数；整份重写时用户手写的注释在一次保存里静默消失。
 *
 * 台面是一个内存读写口（那一份文本是主角，写回之后逐字节比），登记的是用例自己那几格：这一条判的是
 * 设置对象本身，不绑到哪一格产品设置上。
 */
import { describe, expect, it } from "vitest";

import { Settings, type SettingsFile } from "./Settings.js";

/** 那一份文件：内存里的一串文本，`writes` 记着写下去过几次 */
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

/** 一台设置对象：两格（一开关、一列里挑一个），缺省分别是 `false` 与 `en` */
function settingsOn(text: string, warnings: string[] = [], errors: string[] = []): {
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
    expect(() => settings.read("nobodyRegisteredThis")).toThrow(/没有主人/);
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
    ).toThrow(/一格只有一个主人/);
  });
});

describe("那一份 settings.json", () => {
  const text = [
    "{",
    "  // 用户自己写的一句注释",
    '  "language": "zh",',
    "}",
    "",
  ].join("\n");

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
      ["{", "  // 用户自己写的一句注释", '  "language": "zh",', '  "autoTitle": true,', "}", ""].join(
        "\n",
      ),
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
    // 删掉之后按默认生效
    expect(settings.read<string>("language")).toBe("en");
  });

  it("值不合登记：拒（invalid-params），说清哪一格、为什么不收，盘上不动", async () => {
    const { settings, writes } = settingsOn(text);
    await settings.load();
    await expect(settings.write("language", "fr")).rejects.toMatchObject({
      category: "invalid-params",
      code: "input-invalid",
    });
    await expect(settings.write("language", "fr")).rejects.toThrow(/language.*只能收 en、zh 之一/);
    await expect(settings.write("autoTitle", "yes")).rejects.toThrow(/autoTitle.*只能收 true 或 false/);
    expect(writes).toEqual([]);
  });
});

describe("不认得的键与写坏的值", () => {
  it("未知键：不删、不改写，点名一句（同一个键只说一次），再写别的格它还在原文里", async () => {
    const warnings: string[] = [];
    const text = '{\n  "language": "zh",\n  "polInterval": 5000\n}\n';
    const { settings, writes } = settingsOn(text, warnings);
    await settings.load();
    expect(warnings).toEqual(['Cannot read polInterval of "/data/settings.json": unknown field, ignored']);

    // 重读不重复说；写别的格也不再重复说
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
    await expect(failure).rejects.toMatchObject({ category: "invalid-params", code: "config-unreadable" });
    await expect(settings.write("language", "en")).rejects.toThrow(errors[0] ?? "");
    expect(writes).toEqual([]);
  });
});
