import { CORE_VERSION } from "@ai-zen/agents-core";

import { SDK_VERSION } from "../app/version.js";

declare const __HOST_VERSION__: string;

export interface Versions {
  readonly host: string;
  readonly sdk: string;
  readonly core: string;
}

export function hostVersion(): string {
  return __HOST_VERSION__;
}

export function hostVersions(): Versions {
  return { host: __HOST_VERSION__, sdk: SDK_VERSION, core: CORE_VERSION };
}
