/**
 * `settings.json` 那一份的读与写（`TRD.md` §18.3）：JSONC 认不认、写回有没有把别处动掉。
 *
 * 判据为什么是这两条：
 *
 * 1. **写回只动改的那一段**：注释、空行、缩进、键的次序一个字节都不许变（一份人可编辑的文件被我们改一次
 *    就重排一次，人写的内容就静默没了）。
 * 2. **语法不成立时要说清哪一行哪一列**：那句话是人修文件时唯一的线索。
 */
import { describe, expect, it } from "vitest";

import {
  memberOf,
  parseJsonc,
  withMemberAdded,
  withMemberRemoved,
  withValueIn,
  type JsoncNode,
} from "./jsonc.js";

/** 解析出来必须是对象，不然这一份用例拿不到 `members` */
function rootOf(text: string): JsoncNode {
  const parsed = parseJsonc(text);
  if (!parsed.ok) throw new Error(`解析失败：${parsed.error.message}`);
  return parsed.root;
}

describe("JSONC 的读", () => {
  it("注释与尾逗号都认，值的形状与 JSON 一样", () => {
    const text = [
      "{",
      "  // 一句注释",
      "  language: 0,".replace("language: 0", '"language": "zh"'),
      "  /* 块注释",
      "     两行 */",
      '  "autoTitle": false,',
      '  "maxToolOutput": 4096,',
      "}",
      "",
    ].join("\n");

    const root = rootOf(text);
    expect(root.members.map((member) => member.key)).toEqual([
      "language",
      "autoTitle",
      "maxToolOutput",
    ]);
    expect(memberOf(root, "language")?.value.value).toBe("zh");
    expect(memberOf(root, "maxToolOutput")?.value.value).toBe(4096);
  });

  it("数组与嵌套对象都读得出来（写口的判定要整份读完才知道语法成不成立）", () => {
    const root = rootOf('{\n  "a": [1, 2, {"b": null}, ],\n  "c": { "d": true },\n}');
    expect(memberOf(root, "a")?.value.elements.map((one) => one.value)).toEqual([
      1,
      2,
      undefined,
    ]);
    expect(memberOf(root, "c")?.value.members.map((member) => member.key)).toEqual(["d"]);
  });

  it("语法不成立：交回哪一行哪一列，不是一句「读不出来」", () => {
    const parsed = parseJsonc('{\n  "a": 1,\n  "b": \n}');
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.line).toBe(4);
    expect(parsed.error.message).toMatch(/Unexpected character/);

    const unterminated = parseJsonc('{\n  "a": "没有收尾\n}');
    expect(unterminated.ok).toBe(false);
    if (unterminated.ok) return;
    expect(unterminated.error.line).toBe(2);
  });
});

describe("写回只动那一格", () => {
  const text = [
    "{",
    "  // 上面这句注释跟着这一格",
    '  "language": "zh",',
    "",
    "  /* 这一格改完不该动 */",
    '  "autoTitle": false,',
    "}",
    "",
  ].join("\n");

  it("换一格的值：注释、空行、缩进、键序、尾逗号原样", () => {
    const root = rootOf(text);
    const member = memberOf(root, "autoTitle");
    if (member === undefined) throw new Error("没找到那一格");
    const next = withValueIn(text, member, true);
    expect(next).toBe(text.replace('"autoTitle": false', '"autoTitle": true'));
  });

  it("加一格：跟在最后一个成员那一行之后，缩进照那一行", () => {
    const root = rootOf(text);
    const next = withMemberAdded(text, root, "maxToolOutput", 4096);
    // 那一份的最后一个成员带着尾逗号，新加的这一个也跟着带（不改那一份文件的风格）
    expect(next).toBe(
      [
        "{",
        "  // 上面这句注释跟着这一格",
        '  "language": "zh",',
        "",
        "  /* 这一格改完不该动 */",
        '  "autoTitle": false,',
        '  "maxToolOutput": 4096,',
        "}",
        "",
      ].join("\n"),
    );
  });

  it("那一份有尾逗号：新加的那一格也带尾逗号（不改变那份文件的风格）", () => {
    const withComma = '{\n  "language": "zh",\n}\n';
    const next = withMemberAdded(withComma, rootOf(withComma), "autoTitle", false);
    expect(next).toBe('{\n  "language": "zh",\n  "autoTitle": false,\n}\n');
  });

  it("空对象：进一格、换行，花括号还在原来那一行", () => {
    const empty = "{}\n";
    expect(withMemberAdded(empty, rootOf(empty), "language", "zh")).toBe(
      '{\n  "language": "zh"\n}\n',
    );
  });

  it("删一格：它独占一行就整行删掉，别的字节不动", () => {
    const root = rootOf(text);
    const member = memberOf(root, "language");
    if (member === undefined) throw new Error("没找到那一格");
    expect(withMemberRemoved(text, member)).toBe(
      ["{", "  // 上面这句注释跟着这一格", "", "  /* 这一格改完不该动 */", '  "autoTitle": false,', "}", ""].join(
        "\n",
      ),
    );
  });

  it("删最后一个成员：前一个的逗号留着当尾逗号（JSONC 认它），那一行不留空洞", () => {
    const root = rootOf(text);
    const member = memberOf(root, "autoTitle");
    if (member === undefined) throw new Error("没找到那一格");
    const next = withMemberRemoved(text, member);
    expect(rootOf(next).members.map((one) => one.key)).toEqual(["language"]);
    expect(next).toBe(
      ["{", "  // 上面这句注释跟着这一格", '  "language": "zh",', "", "  /* 这一格改完不该动 */", "}", ""].join(
        "\n",
      ),
    );
  });

  it("一行写了好几个成员：就地摘掉那一个，不删整行", () => {
    const inline = '{ "a": 1, "b": 2, "c": 3 }\n';
    const root = rootOf(inline);
    const b = memberOf(root, "b");
    if (b === undefined) throw new Error("没找到那一格");
    expect(withMemberRemoved(inline, b)).toBe('{ "a": 1, "c": 3 }\n');

    const first = memberOf(root, "a");
    if (first === undefined) throw new Error("没找到那一格");
    expect(withMemberRemoved(inline, first)).toBe('{ "b": 2, "c": 3 }\n');
  });
});
