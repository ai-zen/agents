import type { ModelDeclaration } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import { dimensionSchema, type Dimension } from "../definition/Permissions.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../link/hostError.js";
import type { Candidates } from "./Sources.js";

const COUNTING_DECLARATION: ModelDeclaration = { input: ["text", "image", "file"], tools: true };

const DIMENSIONS: readonly Dimension[] = dimensionSchema.options;

export const REREAD_STAGES = ["config", "definitions"] as const;

export type ReloadStage = (typeof REREAD_STAGES)[number];

export type WorkspaceReloadDeps = Pick<
  App,
  "workspaces" | "config" | "definitions" | "sources" | "events" | "sessions" | "log"
>;

export type ReloadCounts = Readonly<Record<Dimension, number>>;

export interface ReloadedSource {
  readonly id: string;
  readonly counts: ReloadCounts;

  readonly failed: boolean;
}

export interface NotRefreshedWorkspace {
  readonly workspaceId: string;
  readonly cwd: string;
  readonly live: boolean;
}

export interface WorkspaceReloadReport {
  readonly workspaceId: string;
  readonly cwd: string;

  readonly live: boolean;
  readonly reread: Readonly<Record<ReloadStage, boolean>>;
  readonly errors: readonly { readonly stage: ReloadStage; readonly reason: string }[];
  readonly sources: readonly ReloadedSource[];
  readonly available: ReloadCounts;

  readonly notRefreshed: readonly NotRefreshedWorkspace[];
}

export async function reloadWorkspace(
  app: WorkspaceReloadDeps,
  workspaceId: string,
): Promise<WorkspaceReloadReport> {
  const row = app.workspaces.row(workspaceId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "workspace-missing",
      `重装不了项目「${workspaceId}」：库上没有这一行`,
      { entity: "workspace", workspaceId },
    );
  }
  const cwd = row.cwd;

  const opened = app.workspaces.get(workspaceId);
  const liveWorkspace =
    opened === undefined
      ? undefined
      : await opened.then(
          (workspace) => workspace,
          () => undefined,
        );
  const live = liveWorkspace !== undefined;

  const notRefreshed = app.workspaces
    .list()
    .filter((other) => other.id !== workspaceId)
    .map((other) => ({
      workspaceId: other.id,
      cwd: other.cwd,
      live: app.workspaces.get(other.id) !== undefined,
    }));

  const errors: { stage: ReloadStage; reason: string }[] = [];
  const reread = {
    config: await rereadStage("config", () => app.config.reload(), errors, app.log),
    definitions: await rereadStage("definitions", () => app.definitions.load(), errors, app.log),
  };

  if (reread.config) await app.sessions.refreshModels();

  liveWorkspace?.forget();
  const failed = new Set<string>();
  for (const source of app.sources.list()) {

    source.forget?.(cwd);
    try {
      await source.discover(cwd);
    } catch (cause) {
      failed.add(source.id);
      app.log.warn(
        `Source "${source.id}" failed to discover "${cwd}": ${describe(cause)}; skipped`,
      );
    }
  }

  const readings = readingsOf(app, cwd, failed);

  const seated = await app.sessions.reassemble(workspaceId);

  app.events.emit({
    name: "workspace.refreshed",
    workspaceId,
    cwd,
    live,
    available: { ...readings.counts },

    seated,
  });

  return {
    workspaceId,
    cwd,
    live,
    reread,
    errors,
    sources: readings.sources,
    available: readings.counts,
    notRefreshed,
  };
}

interface Readings {
  readonly sources: readonly ReloadedSource[];
  readonly counts: ReloadCounts;
}

function readingsOf(app: WorkspaceReloadDeps, cwd: string, failed: ReadonlySet<string>): Readings {
  const sources: ReloadedSource[] = [];
  const totals = emptyCounts();

  for (const source of app.sources.list()) {
    let listed: Candidates;
    try {
      listed = source.candidates({ cwd, model: COUNTING_DECLARATION });
    } catch (cause) {
      app.log.warn(
        `Source "${source.id}" failed to report its candidates for "${cwd}": ${describe(cause)}; skipped`,
      );
      sources.push({ id: source.id, counts: emptyCounts(), failed: true });
      continue;
    }

    const counts: Record<Dimension, number> = emptyCounts();
    for (const candidate of listed) counts[candidate.dimension] += 1;
    for (const dimension of DIMENSIONS) totals[dimension] += counts[dimension];

    sources.push({ id: source.id, counts, failed: failed.has(source.id) });
  }

  return { sources, counts: totals };
}

function emptyCounts(): Record<Dimension, number> {
  const counts = {} as Record<Dimension, number>;
  for (const dimension of DIMENSIONS) counts[dimension] = 0;
  return counts;
}

async function rereadStage(
  stage: ReloadStage,
  run: () => Promise<void>,
  errors: { stage: ReloadStage; reason: string }[],
  log: Log,
): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (cause) {
    const reason = describe(cause);
    log.warn(
      `Reloading "${stage}" failed: ${reason}; this project keeps running on the previous one`,
    );
    errors.push({ stage, reason });
    return false;
  }
}
