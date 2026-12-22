import { readFileSync } from "node:fs";

declare const __SDK_VERSION__: string | undefined;

// 版本只在 package.json 里定义；打包时由 define 注入 __SDK_VERSION__，直接跑 dist 时读包自己的 package.json。
function ownVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    version?: unknown;
  };
  if (typeof pkg.version !== "string" || pkg.version.length === 0) {
    throw new Error("cannot read this package's version: package.json has no version field");
  }
  return pkg.version;
}

export const SDK_VERSION: string =
  typeof __SDK_VERSION__ === "string" ? __SDK_VERSION__ : ownVersion();

export const CLIENT_USER_AGENT = `ai-zen-agents/${SDK_VERSION}`;
