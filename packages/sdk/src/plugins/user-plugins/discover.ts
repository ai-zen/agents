import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe } from "../../app/document.js";
import { entryPathOf, readManifest } from "./manifest.js";
import type { InstallProblem } from "./reason.js";

export interface PluginCandidate {
  readonly id: string;

  readonly dir: string;

  readonly entryPath: string;
  readonly requires: readonly string[];
}

export interface DiscoveryFailure {
  readonly id: string;
  readonly problem: InstallProblem;
}

export interface Discovery {
  readonly candidates: readonly PluginCandidate[];
  readonly failures: readonly DiscoveryFailure[];
}

export async function discoverPlugins(dir: string): Promise<Discovery> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { candidates: [], failures: [] };
    throw cause;
  }

  const candidates: PluginCandidate[] = [];
  const failures: DiscoveryFailure[] = [];

  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(byName);

  for (const id of dirs) {
    const pluginDir = join(dir, id);
    const manifestFile = join(pluginDir, "plugin.json");
    let text: string;
    try {
      text = await readFile(manifestFile, "utf-8");
    } catch (cause) {
      failures.push({
        id,
        problem:
          (cause as NodeJS.ErrnoException).code === "ENOENT"
            ? { key: "manifest-missing" }
            : { key: "manifest-unreadable", file: manifestFile, why: describe(cause) },
      });
      continue;
    }

    let document: unknown;
    try {
      document = JSON.parse(text);
    } catch (cause) {
      failures.push({
        id,
        problem: { key: "manifest-not-json", file: manifestFile, why: describe(cause) },
      });
      continue;
    }

    const reading = readManifest(id, pluginDir, document);
    if (!reading.ok) {
      failures.push({ id, problem: reading.problem });
      continue;
    }
    candidates.push({
      id,
      dir: pluginDir,
      entryPath: entryPathOf(pluginDir, reading.manifest),
      requires: reading.manifest.requires,
    });
  }

  return { candidates, failures };
}

export function byName(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
