import { readFileSync } from "node:fs";

import { CORE_VERSION } from "@ai-zen/agents-core";
import { SDK_VERSION } from "@ai-zen/agents-sdk";

export interface Versions {
  readonly host: string;
  readonly sdk: string;
  readonly core: string;
}

export function hostVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version?: unknown;
  };
  if (typeof pkg.version !== "string" || pkg.version.length === 0) {
    throw new Error("无法读取宿主版本：package.json 没有 version");
  }
  return pkg.version;
}

export function hostVersions(): Versions {
  return { host: hostVersion(), sdk: SDK_VERSION, core: CORE_VERSION };
}
