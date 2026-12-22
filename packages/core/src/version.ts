import { readFileSync } from "node:fs";

declare const __CORE_VERSION__: string | undefined;

// 版本只在 package.json 里定义；打包时由 define 注入 __CORE_VERSION__，直接跑 dist 时读包自己的 package.json。
function ownVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version?: unknown;
  };
  if (typeof pkg.version !== "string" || pkg.version.length === 0) {
    throw new Error("cannot read this package's version: package.json has no version");
  }
  return pkg.version;
}

export const CORE_VERSION: string =
  typeof __CORE_VERSION__ === "string" ? __CORE_VERSION__ : ownVersion();
