/**
 * 版本号那一格与 `package.json` 的对账。
 *
 * `version.ts` 里的常量是宿主报的 `versions.core` 与出网自称里那一段的来源之一（另一处是
 * `packages/host/rolldown.config.mjs` 在构建期从本包的 `package.json` 烘进去的那个数）。两处对不上
 * 不会有任何一处报错：`host.initialize` 报的 Core 版本与 `package.json` 说的会悄悄分家。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CORE_VERSION } from "./version.js";

describe("Core 版本号", () => {
  it("与 package.json 的 version 逐字相同", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    expect(CORE_VERSION).toBe(pkg.version);
  });
});
