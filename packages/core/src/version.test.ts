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
