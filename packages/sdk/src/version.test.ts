/**
 * 版本号那一格与 `package.json` 的对账。
 *
 * `version.ts` 里的常量是出网自称与握手报的那两个数之一（`SDK_VERSION` 出网进 `User-Agent`，
 * 宿主那一份 `versions.sdk` 由 `packages/host/rolldown.config.mjs` 在构建期从本包的 `package.json`
 * 烘进去）。两处对不上不会有任何一处报错：出网自称停在旧数上、服务方按它认客户端，而握手报的是新数。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { SDK_VERSION } from "./app/version.js";

describe("SDK 版本号", () => {
  it("与 package.json 的 version 逐字相同", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    expect(SDK_VERSION).toBe(pkg.version);
  });
});
