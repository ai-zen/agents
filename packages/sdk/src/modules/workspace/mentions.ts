import { readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import type { App } from "../../app/App.js";
import type { Clock } from "../../app/ports.js";
import { HostError } from "../../app/errors.js";

const LIMIT = 500;

const MAX_DEPTH = 6;

const SCAN_TIMEOUT_MS = 5_000;

const CACHE_TTL_MS = 15_000;

const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  "target",
  "vendor",
]);

export type MentionFiles =
  { readonly state: "scanning" } | { readonly state: "ready"; readonly files: readonly string[] };

const cache = new Map<
  string,
  { readonly cwd: string; readonly at: number; readonly files: string[] }
>();

const inFlight = new Set<string>();

export type MentionDeps = Pick<App, "workspaces" | "clock">;

export interface MentionFileList {
  readonly state: "scanning" | "ready";
  readonly files: string[];
}

export async function mentionFileList(
  deps: MentionDeps,
  workspaceId: string,
  query?: string,
): Promise<MentionFileList> {
  const listed = await listMentionFiles(deps, workspaceId, query);
  if (listed.state === "scanning") return { state: "scanning", files: [] };
  return { state: "ready", files: [...listed.files] };
}

export async function listMentionFiles(
  deps: MentionDeps,
  workspaceId: string,
  query?: string,
): Promise<MentionFiles> {
  const row = deps.workspaces.row(workspaceId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "workspace-missing",
      `找不到项目「${workspaceId}」：库上没有这一行`,
      { entity: "workspace", workspaceId },
    );
  }

  const cwd = row.cwd;
  const hit = cache.get(workspaceId);
  if (hit !== undefined && hit.cwd === cwd && deps.clock.now() - hit.at < CACHE_TTL_MS) {
    return { state: "ready", files: filterOf(hit.files, query) };
  }

  const info = await stat(cwd).catch(() => null);
  if (info === null || !info.isDirectory()) {
    throw new HostError(
      "not-found",
      "workspace-cwd-missing",
      `项目「${workspaceId}」的目录「${cwd}」已经不在了`,
      { entity: "workspace", workspaceId, cwd },
    );
  }

  if (!inFlight.has(workspaceId)) {
    inFlight.add(workspaceId);
    void listIn(cwd, deps.clock)
      .then((files) => cache.set(workspaceId, { cwd, at: deps.clock.now(), files }))
      .catch(() => undefined)
      .finally(() => inFlight.delete(workspaceId));
  }

  return { state: "scanning" };
}

async function listIn(cwd: string, clock: Clock): Promise<string[]> {
  const found: string[] = [];
  const deadline = clock.now() + SCAN_TIMEOUT_MS;

  const walk = async (directory: string, depth: number): Promise<void> => {
    if (clock.now() > deadline) return;

    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (clock.now() > deadline) return;

      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".")) continue;
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;

        if (depth < MAX_DEPTH - 1) await walk(full, depth + 1);
        continue;
      }

      if (!entry.isFile()) continue;
      found.push(relative(cwd, full).split(sep).join("/"));
    }
  };

  await walk(cwd, 0);
  return found.sort().slice(0, LIMIT);
}

function filterOf(files: readonly string[], query: string | undefined): readonly string[] {
  const needle = query?.toLowerCase();
  if (needle === undefined) return files;
  return files.filter((path) => path.toLowerCase().includes(needle));
}
