import { readFileSync } from "node:fs";

import { CORE_VERSION } from "@ai-zen/agents-core";
import { SDK_VERSION, type Versions } from "@ai-zen/agents-sdk";

export function hostVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version?: unknown;
  };
  if (typeof pkg.version !== "string" || pkg.version.length === 0) {
    throw new Error("cannot read the host version: package.json has no version");
  }
  return pkg.version;
}

export function hostVersions(): Versions {
  return { host: hostVersion(), sdk: SDK_VERSION, core: CORE_VERSION };
}
