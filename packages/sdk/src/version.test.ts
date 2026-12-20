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
