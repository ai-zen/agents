import { pathToFileURL } from "node:url";

import type { App } from "../app/App.js";
import { describe } from "../app/document.js";
import type { PluginCandidate } from "./discover.js";
import type { InstallProblem } from "./reason.js";

export interface LoadedPlugin {
  readonly id: string;
  readonly requires: readonly string[];
  readonly install: (app: App) => void;
}

export type LoadReading =
  | { readonly ok: true; readonly plugin: LoadedPlugin }
  | { readonly ok: false; readonly problem: InstallProblem };

export async function loadPlugin(candidate: PluginCandidate): Promise<LoadReading> {
  let module: unknown;
  try {
    module = await import(pathToFileURL(candidate.entryPath).href);
  } catch (cause) {
    return {
      ok: false,
      problem: { key: "entry-unloadable", entry: candidate.entryPath, why: describe(cause) },
    };
  }

  const exported = (module as { readonly default?: unknown } | null)?.default;
  const install = installOf(exported);
  if (install === undefined) {
    return { ok: false, problem: { key: "entry-not-install", entry: candidate.entryPath } };
  }
  return {
    ok: true,
    plugin: { id: candidate.id, requires: candidate.requires, install },
  };
}

function installOf(exported: unknown): ((app: App) => void) | undefined {
  if (typeof exported === "function") return exported as (app: App) => void;
  if (typeof exported !== "object" || exported === null) return undefined;
  const install = (exported as { readonly install?: unknown }).install;
  if (typeof install !== "function") return undefined;
  return (app: App) => {
    (install as (app: App) => void).call(exported, app);
  };
}
