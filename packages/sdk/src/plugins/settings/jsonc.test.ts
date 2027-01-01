import { describe, expect, it } from "vitest";

import {
  memberOf,
  parseJsonc,
  withMemberAdded,
  withMemberRemoved,
  withValueIn,
  type JsoncNode,
} from "./jsonc.js";

function rootOf(text: string): JsoncNode {
  const parsed = parseJsonc(text);
  if (!parsed.ok) throw new Error(`解析失败：${parsed.error.source}`);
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
      '  "auto_title": false,',
      '  "max_tool_output": 4096,',
      "}",
      "",
    ].join("\n");

    const root = rootOf(text);
    expect(root.members.map((member) => member.key)).toEqual([
      "language",
      "auto_title",
      "max_tool_output",
    ]);
    expect(memberOf(root, "language")?.value.value).toBe("zh");
    expect(memberOf(root, "max_tool_output")?.value.value).toBe(4096);
  });

  it("数组与嵌套对象都读得出来（写口的判定要整份读完才知道语法成不成立）", () => {
    const root = rootOf('{\n  "a": [1, 2, {"b": null}, ],\n  "c": { "d": true },\n}');
    expect(memberOf(root, "a")?.value.elements.map((one) => one.value)).toEqual([1, 2, undefined]);
    expect(memberOf(root, "c")?.value.members.map((member) => member.key)).toEqual(["d"]);
  });

  it("语法不成立：交回哪一行哪一列，不是一句「读不出来」", () => {
    const parsed = parseJsonc('{\n  "a": 1,\n  "b": \n}');
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.line).toBe(4);
    expect(parsed.error.source).toContain("Unexpected character");

    const unterminated = parseJsonc('{\n  "a": "没有收尾\n}');
    expect(unterminated.ok).toBe(false);
    if (unterminated.ok) return;
    expect(unterminated.error.line).toBe(2);
  });
});

describe("写回只动那一格", () => {
  const text = [
    "{",
    "  // 上面这句注释跟着这个字段",
    '  "language": "zh",',
    "",
    "  /* 这个字段改完不该动 */",
    '  "auto_title": false,',
    "}",
    "",
  ].join("\n");

  it("换一格的值：注释、空行、缩进、键序、尾逗号原样", () => {
    const root = rootOf(text);
    const member = memberOf(root, "auto_title");
    if (member === undefined) throw new Error("没找到那个字段");
    const next = withValueIn(text, member, true);
    expect(next).toBe(text.replace('"auto_title": false', '"auto_title": true'));
  });

  it("加一格：跟在最后一个成员那一行之后，缩进照那一行", () => {
    const root = rootOf(text);
    const next = withMemberAdded(text, root, "max_tool_output", 4096);

    expect(next).toBe(
      [
        "{",
        "  // 上面这句注释跟着这个字段",
        '  "language": "zh",',
        "",
        "  /* 这个字段改完不该动 */",
        '  "auto_title": false,',
        '  "max_tool_output": 4096,',
        "}",
        "",
      ].join("\n"),
    );
  });

  it("那一份有尾逗号：新加的那一格也带尾逗号（不改变那份文件的风格）", () => {
    const withComma = '{\n  "language": "zh",\n}\n';
    const next = withMemberAdded(withComma, rootOf(withComma), "auto_title", false);
    expect(next).toBe('{\n  "language": "zh",\n  "auto_title": false,\n}\n');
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
    if (member === undefined) throw new Error("没找到那个字段");
    expect(withMemberRemoved(text, member)).toBe(
      [
        "{",
        "  // 上面这句注释跟着这个字段",
        "",
        "  /* 这个字段改完不该动 */",
        '  "auto_title": false,',
        "}",
        "",
      ].join("\n"),
    );
  });

  it("删最后一个成员：前一个的逗号留着当尾逗号（JSONC 认它），那一行不留空洞", () => {
    const root = rootOf(text);
    const member = memberOf(root, "auto_title");
    if (member === undefined) throw new Error("没找到那个字段");
    const next = withMemberRemoved(text, member);
    expect(rootOf(next).members.map((one) => one.key)).toEqual(["language"]);
    expect(next).toBe(
      [
        "{",
        "  // 上面这句注释跟着这个字段",
        '  "language": "zh",',
        "",
        "  /* 这个字段改完不该动 */",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("一行写了好几个成员：就地摘掉那一个，不删整行", () => {
    const inline = '{ "a": 1, "b": 2, "c": 3 }\n';
    const root = rootOf(inline);
    const b = memberOf(root, "b");
    if (b === undefined) throw new Error("没找到那个字段");
    expect(withMemberRemoved(inline, b)).toBe('{ "a": 1, "c": 3 }\n');

    const first = memberOf(root, "a");
    if (first === undefined) throw new Error("没找到那个字段");
    expect(withMemberRemoved(inline, first)).toBe('{ "b": 2, "c": 3 }\n');
  });
});
