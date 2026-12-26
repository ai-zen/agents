import { statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";

import type { ModelDeclaration } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { emitFact } from "../../app/events.js";
import { HostError } from "../../app/errors.js";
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

export interface MentionFileList {
  readonly state: "scanning" | "ready";
  readonly files: string[];
}

export interface RemovedWorkspace {
  readonly sessions: string[];
  readonly messages: number;
  readonly inbox: number;
}

export class Workspaces {
  private readonly live = new Map<string, Promise<Workspace>>();

  private readonly mentionCache = new Map<
    string,
    { readonly cwd: string; readonly scannedAt: number; readonly files: string[] }
  >();

  private readonly mentionInFlight = new Set<string>();

  constructor(private readonly app: WorkspacesDeps) {}

  row(id: string): WorkspaceRow | undefined {
    return this.app.store.workspaces.get(id);
  }

  list(): WorkspaceRow[] {
    return this.app.store.workspaces.list();
  }

  ensure(cwd: string, name?: string): WorkspaceRow {
    const absolute = resolve(cwd);
    const stat = statSync(absolute, { throwIfNoEntry: false });
    if (stat === undefined || !stat.isDirectory()) {
      throw new HostError(
        "cwd-not-directory",
        this.app.translator.t("无法创建项目：提供的路径「{path}」不是现有目录", {
          path: absolute,
        }),
        { field: "cwd", value: cwd },
      );
    }
    const existing = this.app.store.workspaces.byCwd(absolute);
    if (existing !== undefined) return existing;
    const row: WorkspaceRow = {
      id: this.app.ids.next(),
      cwd: absolute,
      name: name === undefined || name === "" ? basename(absolute) : name,
      createdAt: this.app.clock.now(),
    };
    this.app.store.workspaces.put(row);

    emitFact(this.app.events, { name: "workspace.created", workspaceId: row.id, cwd: row.cwd });
    return row;
  }

  get(id: string): Promise<Workspace> | undefined {
    return this.live.get(id);
  }

  rename(id: string, name: string): WorkspaceRow {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "workspace-missing",
        this.app.translator.t("无法重命名项目「{workspaceId}」：存储中没有该记录", {
          workspaceId: id,
        }),
        {
          entity: "workspace",
          workspaceId: id,
        },
      );
    }
    const next: WorkspaceRow = { ...row, name };
    this.app.store.workspaces.put(next);
    return next;
  }

  open(id: string): Promise<Workspace> {
    const existing = this.live.get(id);
    if (existing !== undefined) return existing;
    if (this.row(id) === undefined) {
      throw new HostError(
        "workspace-missing",
        this.app.translator.t("无法打开项目「{workspaceId}」：存储中没有该记录", {
          workspaceId: id,
        }),
        {
          entity: "workspace",
          workspaceId: id,
        },
      );
    }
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
    const cwd = this.row(id)?.cwd;
    const sessions = this.app.store.sessions.listByWorkspace(id).map((row) => row.id);
    let messages = 0;
    let inbox = 0;
    for (const sessionId of sessions) {
      const removed = await this.app.sessions.delete(sessionId);
      messages += removed.messages;
      inbox += removed.inbox;
    }
    this.app.store.workspaces.delete(id);

    this.live.delete(id);

    if (cwd !== undefined) this.app.settings.forgetProject(cwd);

    emitFact(this.app.events, {
      name: "workspace.removed",
      workspaceId: id,
      sessions: sessions.length,
    });
    return { sessions, messages, inbox };
  }

  async mentionFileList(workspaceId: string, query?: string): Promise<MentionFileList> {
    const listed = await this.listMentionFiles(workspaceId, query);
    if (listed.state === "scanning") return { state: "scanning", files: [] };
    return { state: "ready", files: [...listed.files] };
  }

  private async listMentionFiles(workspaceId: string, query?: string): Promise<MentionFiles> {
    const row = this.row(workspaceId);
    if (row === undefined) {
      throw new HostError(
        "workspace-missing",
        this.app.translator.t("未找到项目「{workspaceId}」：存储中没有该记录", { workspaceId }),
        {
          entity: "workspace",
          workspaceId,
        },
      );
    }

    const cwd = row.cwd;
    const hit = this.mentionCache.get(workspaceId);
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
        this.app.translator.t("项目「{workspaceId}」的目录「{cwd}」不存在", { workspaceId, cwd }),
        {
          entity: "workspace",
          workspaceId,
          cwd,
        },
      );
    }

    if (!this.mentionInFlight.has(workspaceId)) {
      this.mentionInFlight.add(workspaceId);
      void listIn(cwd, this.app.clock)
        .then((files) =>
          this.mentionCache.set(workspaceId, { cwd, scannedAt: this.app.clock.now(), files }),
        )
        .catch(() => undefined)
        .finally(() => this.mentionInFlight.delete(workspaceId));
    }

    return { state: "scanning" };
  }

  async reload(
    workspaceId: string,
    options?: { readonly toolChange?: ToolChangeMode },
  ): Promise<WorkspaceReloadReport> {
    const row = this.row(workspaceId);
    if (row === undefined) {
      throw new HostError(
        "workspace-missing",
        this.app.translator.t("无法重新加载项目「{workspaceId}」：存储中没有该记录", {
          workspaceId,
        }),
        { entity: "workspace", workspaceId },
      );
    }
    const cwd = row.cwd;

    const opened = this.get(workspaceId);
    const liveWorkspace =
      opened === undefined
        ? undefined
        : await opened.then(
            (workspace) => workspace,
            () => undefined,
          );
    const live = liveWorkspace !== undefined;

    const notRefreshed = this.list()
      .filter((other) => other.id !== workspaceId)
      .map((other) => ({
        workspaceId: other.id,
        cwd: other.cwd,
        live: this.get(other.id) !== undefined,
      }));

    const errors: { stage: ReloadStage; reason: string }[] = [];
    const reread = {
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

    if (reread.models) await this.app.sessions.refreshModels();

    liveWorkspace?.forget();
    const failed = new Set<string>();
    for (const source of this.app.sources.list()) {
      source.forget?.(cwd);
      try {
        await source.discover(cwd);
      } catch (cause) {
        failed.add(source.id);
        this.app.log.warn(
          this.app.translator.t("来源「{source}」未能发现「{cwd}」：{why}；已跳过", {
            source: source.id,
            cwd,
            why: describe(cause),
          }),
        );
      }
    }

    const readings = readingsOf(this.app, cwd, failed);

    const seated = await this.app.sessions.reassemble(workspaceId, options);

    this.app.events.emit({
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
}

interface Readings {
  readonly sources: readonly ReloadedSource[];
  readonly counts: ReloadCounts;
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
        app.translator.t("来源「{source}」未能报出「{cwd}」的候选：{why}；已跳过", {
          source: source.id,
          cwd,
          why: describe(cause),
        }),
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
  t: Translator,
): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (cause) {
    const reason = describe(cause);
    log.warn(
      t("重新读取「{stage}」失败：{why}；这个项目继续使用上一次的那一份", {
        stage,
        why: reason,
      }),
    );
    errors.push({ stage, reason });
    return false;
  }
}
