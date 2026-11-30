/**
 * 版本常量的体检：`CORE_VERSION` / `SDK_VERSION` 与各自 `package.json` 的 `version` 必须一致。
 *
 * 那两个常量是写死在源码里的（内联进客户端产物之后没有 `package.json` 可读），所以「忘了跟着
 * 抬版」这件事只能靠一条用例发现。放在宿主这一侧：它有 node 类型，也在同一次发布里。
 */

import { readFileSync } from "node:fs";

import { CORE_VERSION } from "@ai-zen/agents-core";
import { SDK_VERSION } from "@ai-zen/agents-sdk";
import { describe, expect, it } from "vitest";

/** 读一个包的 `version`（路径相对本文件，只在用例里用） */
function packageVersion(relative: string): string {
  const parsed: unknown = JSON.parse(
    readFileSync(new URL(relative, import.meta.url), "utf8"),
  );
  const version = (parsed as { version?: unknown }).version;
  if (typeof version !== "string") throw new Error(`${relative} 里没有 version`);
  return version;
}

describe("版本常量与 package.json 一致", () => {
  it("core", () => {
    expect(CORE_VERSION).toBe(packageVersion("../../core/package.json"));
  });

  it("sdk", () => {
    expect(SDK_VERSION).toBe(packageVersion("../../sdk/package.json"));
  });
});
