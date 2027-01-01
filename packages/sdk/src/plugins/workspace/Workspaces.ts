import { statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";

import type { ModelDeclaration } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { emitFact } from "../../app/events.js";
import { HostError } from "../../app/errors.js";
import { logIfSlow } from "../../app/ports.js";
import { workspaceMissing } from "./errors.js";
import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";
import { dimensionSchema, type Dimension } from "../agents/Permissions.js";
import type { Candidates } from "./Sources.js";
import type { ReloadCounts, ReloadedSource, ReloadStage, WorkspaceReloadReport } from "./reload.js";
import type { WorkspaceRow } from "./records.js";
import type { ToolChangeMode } from "../session/tools.js";
import { Workspace } from "./Workspace.js";

export type WorkspacesDeps = Pick<
  App,
  | "store"
  | "sessions"
  | "sources"
  | "has"
  | "workspaces"
  | "events"
  | "clock"
  | "ids"
  | "log"
  | "settings"
  | "models"
  | "translator"
  | "agents"
>;

const MENTION_LIMIT = 500;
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
const COUNTING_DECLARATION: ModelDeclaration = { input: ["text", "image", "file"], tools: true };
const DIMENSIONS: readonly Dimension[] = dimensionSchema.options;

type MentionFiles =
  { readonly state: "scanning" } | { readonly state: "ready"; readonly files: readonly string[] };

interface MentionFileList {
  readonly state: "scanning" | "ready";
  readonly files: string[];
}

export interface RemovedWorkspace {
  readonly sessions: string[];
  readonly message_count: number;
  readonly inbox_count: number;
}

export class Workspaces {
  private readonly live = new Map<string, Promise<Workspace>>();

  private readonly mentionCache = new Map<
    string,
    { readonly cwd: string; readonly scannedAt: number; readonly files: string[] }
  >();

  private readonly mentionInFlight = new Set<string>();

  constructor(private readonly app: WorkspacesDeps) {}

  async row(id: string): Promise<WorkspaceRow | undefined> {
    return await this.app.store.workspaces.get(id);
  }

  async list(): Promise<WorkspaceRow[]> {
    return await this.app.store.workspaces.list();
  }

  async ensure(cwd: string, name?: string): Promise<WorkspaceRow> {
    const absolute = resolve(cwd);
    const stat = statSync(absolute, { throwIfNoEntry: false });
    if (stat === undefined || !stat.isDirectory()) {
      throw new HostError(
        "cwd-not-directory",
        this.app.translator.t(
          'Cannot create a workspace: the path given, "{path}", is not an existing directory',
          {
            path: absolute,
          },
        ),
        { field: "cwd", value: cwd },
      );
    }
    const existing = await this.app.store.workspaces.byCwd(absolute);
    if (existing !== undefined) return existing;
    const row: WorkspaceRow = {
      id: this.app.ids.next(),
      cwd: absolute,
      name: name === undefined || name === "" ? basename(absolute) : name,
      created_at: this.app.clock.now(),
    };
    await this.app.store.workspaces.put(row);

    emitFact(this.app.events, { name: "workspace.created", workspace_id: row.id, cwd: row.cwd });
    return row;
  }

  get(id: string): Promise<Workspace> | undefined {
    return this.live.get(id);
  }

  async rename(id: string, name: string): Promise<WorkspaceRow> {
    const row = await this.row(id);
    if (row === undefined) {
      throw workspaceMissing(
        id,
        this.app.translator.t,
        'Cannot rename workspace "{workspace_id}": the store holds no such record',
      );
    }
    const next: WorkspaceRow = { ...row, name };
    await this.app.store.workspaces.put(next);
    return next;
  }

  async open(id: string): Promise<Workspace> {
    const existing = this.live.get(id);
    if (existing !== undefined) return existing;
    if ((await this.row(id)) === undefined) {
      throw workspaceMissing(
        id,
        this.app.translator.t,
        'Cannot open workspace "{workspace_id}": the store holds no such record',
      );
    }
    const raced = this.live.get(id);
    if (raced !== undefined) return raced;
    const workspace = new Workspace(this.app, id);
    const opened = workspace.discover().then(
      () => workspace,
      (cause: unknown) => {
        this.live.delete(id);
        throw cause;
      },
    );
    this.live.set(id, opened);
    return opened;
  }

  async remove(id: string): Promise<RemovedWorkspace> {
    const cwd = (await this.row(id))?.cwd;
    const sessions = (await this.app.store.sessions.listByWorkspace(id)).map((row) => row.id);
    let message_count = 0;
    let inbox_count = 0;
    for (const session_id of sessions) {
      const removed = await this.app.sessions.delete(session_id);
      message_count += removed.message_count;
      inbox_count += removed.inbox_count;
    }
    await this.app.store.workspaces.delete(id);

    this.live.delete(id);

    if (cwd !== undefined) this.app.settings.forgetProject(cwd);

    emitFact(this.app.events, {
      name: "workspace.removed",
      workspace_id: id,
      sessions: sessions.length,
    });
    return { sessions, message_count, inbox_count };
  }

  async mentionFileList(workspace_id: string, query?: string): Promise<MentionFileList> {
    const listed = await this.listMentionFiles(workspace_id, query);
    if (listed.state === "scanning") return { state: "scanning", files: [] };
    return { state: "ready", files: [...listed.files] };
  }

  private async listMentionFiles(workspace_id: string, query?: string): Promise<MentionFiles> {
    const row = await this.row(workspace_id);
    if (row === undefined) {
      throw workspaceMissing(
        workspace_id,
        this.app.translator.t,
        'No workspace "{workspace_id}" was found: the store holds no such record',
      );
    }

    const cwd = row.cwd;
    const hit = this.mentionCache.get(workspace_id);
    if (
      hit !== undefined &&
      hit.cwd === cwd &&
      this.app.clock.now() - hit.scannedAt < CACHE_TTL_MS
    ) {
      return { state: "ready", files: filterOf(hit.files, query) };
    }

    const info = await stat(cwd).catch(() => null);
    if (info === null || !info.isDirectory()) {
      throw new HostError(
        "workspace-cwd-missing",
        this.app.translator.t(
          'The directory "{cwd}" of workspace "{workspace_id}" does not exist',
          { workspace_id, cwd },
        ),
        {
          entity: "workspace",
          workspace_id,
          cwd,
        },
      );
    }

    if (!this.mentionInFlight.has(workspace_id)) {
      this.mentionInFlight.add(workspace_id);
      const startedAt = this.app.clock.now();
      void listIn(cwd, this.app.clock)
        .then((files) => {
          this.mentionCache.set(workspace_id, { cwd, scannedAt: this.app.clock.now(), files });
          const took = this.app.clock.now() - startedAt;
          logIfSlow(this.app.log, took, () =>
            this.app.translator.t("Scanning workspace files took {ms} ms ({count} files)", {
              ms: took,
              count: files.length,
            }),
          );
        })
        .catch(() => undefined)
        .finally(() => this.mentionInFlight.delete(workspace_id));
    }

    return { state: "scanning" };
  }

  async reload(
    workspace_id: string,
    options?: { readonly tool_change?: ToolChangeMode },
  ): Promise<WorkspaceReloadReport> {
    const row = await this.row(workspace_id);
    if (row === undefined) {
      throw workspaceMissing(
        workspace_id,
        this.app.translator.t,
        'Cannot reload workspace "{workspace_id}": the store holds no such record',
      );
    }
    const cwd = row.cwd;
    const startedAt = this.app.clock.now();

    const liveWorkspace = await this.liveWorkspaceOf(workspace_id);
    const live = liveWorkspace !== undefined;

    const not_refreshed = await this.notRefreshedOf(workspace_id);

    const errors: ReloadError[] = [];
    const reread = await this.rereadOf(errors);

    if (reread.models) await this.app.sessions.refreshModels();

    liveWorkspace?.forget();
    const failed = await this.discoverSourcesOf(cwd);

    const readings = readingsOf(this.app, cwd, failed);

    const seated = await this.app.sessions.reassemble(workspace_id, options);

    this.app.events.emit({
      name: "workspace.refreshed",
      workspace_id,
      cwd,
      live,
      available: { ...readings.counts },

      seated,
    });

    const took = this.app.clock.now() - startedAt;
    logIfSlow(this.app.log, took, () =>
      this.app.translator.t('Reloading workspace "{workspace_id}" took {ms} ms', {
        workspace_id,
        ms: took,
      }),
    );

    return {
      workspace_id,
      cwd,
      live,
      reread,
      errors,
      sources: readings.sources,
      available: readings.counts,
      not_refreshed,
    };
  }

  private async liveWorkspaceOf(workspace_id: string): Promise<Workspace | undefined> {
    const opened = this.get(workspace_id);
    if (opened === undefined) return undefined;
    return await opened.then(
      (workspace) => workspace,
      () => undefined,
    );
  }

  private async notRefreshedOf(
    workspace_id: string,
  ): Promise<WorkspaceReloadReport["not_refreshed"]> {
    return (await this.list())
      .filter((other) => other.id !== workspace_id)
      .map((other) => ({
        workspace_id: other.id,
        cwd: other.cwd,
        live: this.get(other.id) !== undefined,
      }));
  }

  private async rereadOf(errors: ReloadError[]): Promise<WorkspaceReloadReport["reread"]> {
    return {
      models: await rereadStage(
        "models",
        () => this.app.models.reload(),
        errors,
        this.app.log,
        this.app.translator.t,
      ),
      agents: await rereadStage(
        "agents",
        () => this.app.agents.load(),
        errors,
        this.app.log,
        this.app.translator.t,
      ),
    };
  }

  private async discoverSourcesOf(cwd: string): Promise<Set<string>> {
    const failed = new Set<string>();
    for (const source of this.app.sources.list()) {
      source.forget?.(cwd);
      try {
        await source.discover(cwd);
      } catch (cause) {
        failed.add(source.id);
        this.app.log.warn(
          this.app.translator.t('Source "{source}" failed to discover "{cwd}": {why}; skipped', {
            source: source.id,
            cwd,
            why: describe(cause),
          }),
        );
      }
    }
    return failed;
  }
}

interface Readings {
  readonly sources: ReloadedSource[];
  readonly counts: ReloadCounts;
}

interface ReloadError {
  readonly stage: ReloadStage;
  readonly reason: string;
}

async function listIn(cwd: string, clock: { now(): number }): Promise<string[]> {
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
  return found.sort().slice(0, MENTION_LIMIT);
}

function filterOf(files: readonly string[], query: string | undefined): readonly string[] {
  const needle = query?.toLowerCase();
  if (needle === undefined) return files;
  return files.filter((path) => path.toLowerCase().includes(needle));
}

function readingsOf(
  app: Pick<WorkspacesDeps, "sources" | "log" | "translator">,
  cwd: string,
  failed: ReadonlySet<string>,
): Readings {
  const sources: ReloadedSource[] = [];
  const totals = emptyCounts();

  for (const source of app.sources.list()) {
    let listed: Candidates;
    try {
      listed = source.candidates({ cwd, model: COUNTING_DECLARATION });
    } catch (cause) {
      app.log.warn(
        app.translator.t(
          'Source "{source}" failed to report its candidates for "{cwd}": {why}; skipped',
          {
            source: source.id,
            cwd,
            why: describe(cause),
          },
        ),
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
  errors: ReloadError[],
  log: Log,
  t: Translator,
): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (cause) {
    const reason = describe(cause);
    log.warn(
      t('Reloading "{stage}" failed: {why}; this project keeps running on the previous one', {
        stage,
        why: reason,
      }),
    );
    errors.push({ stage, reason });
    return false;
  }
}
