import { resolve } from "node:path";

import type { Model, Tool } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import type { HostError } from "../../app/errors.js";
import { logIfSlow } from "../../app/ports.js";
import { DENY_ALL } from "../agents/Permissions.js";
import type { AssemblyRequest } from "../workspace/Assembly.js";
import type { ResolvedModel } from "../models/resolveModel.js";
import type { PeerSessionPosted } from "./peers/names.js";
import { rejectWhyOf } from "./peers.js";
import { lastAssistantAnswer } from "./excerpt.js";
import type { SessionRow } from "./records.js";
import { Session } from "./Session.js";
import type { Sessions, SessionsDeps, WakeOptions } from "./Sessions.js";
import {
  diffTools,
  toolsChangedMessage,
  toolsRecordOf,
  type SessionTools,
  type ToolChangeMode,
} from "./tools.js";
import { deleteSession, type DeletionHost } from "./deletion.js";
import type { DeletedSession } from "./Sessions.js";

type RuntimeApp = SessionsDeps;

export interface RuntimeHost extends DeletionHost {
  row(id: string): Promise<SessionRow | undefined>;
  sessionMissing(id: string, message: string): HostError;
  liveIfAssembled(id: string, live: Promise<Session>, what?: string): Promise<Session | undefined>;
  resolvedForRow(
    row: SessionRow,
    provider_session_id?: string,
    withReasoning?: boolean,
  ): ResolvedModel;
  isAttended(id: string): boolean;
  isHandingOff(id: string): boolean;
  post(input: { from: string; to: string; content: string }): Promise<PeerSessionPosted>;
  noteRuntime(id: string): Promise<void>;
  forget(id: string): void;
  close(id: string): Promise<void>;
  stopReclaimTimer(): void;
  resetAttendance(): void;
  announce(session_id: string, row: SessionRow | null): void;
  clearAttendance(id: string): void;
  cancelHandoff(id: string): boolean;
}

const SESSION_SETTLE_BOUND_MS = 1_500;

export class SessionRuntime {
  private readonly live = new Map<string, Promise<Session>>();

  private readonly restarting = new Map<string, Promise<Session | undefined>>();

  private readonly reported = new Set<string>();

  private readonly deleting = new Map<string, Promise<void>>();

  constructor(
    private readonly app: RuntimeApp,
    private readonly sessions: Sessions,
    private readonly host: RuntimeHost,
  ) {}

  get(id: string): Promise<Session> | undefined {
    return this.live.get(id);
  }

  drop(id: string): void {
    this.live.delete(id);
  }

  restartingOf(id: string): Promise<Session | undefined> | undefined {
    return this.restarting.get(id);
  }

  deletingOf(id: string): Promise<void> | undefined {
    return this.deleting.get(id);
  }

  async liveOf(id: string, what?: string): Promise<Session | undefined> {
    const live = this.live.get(id);
    return live === undefined ? undefined : await this.host.liveIfAssembled(id, live, what);
  }

  async reclaimIdle(): Promise<readonly string[]> {
    const minutes = this.app.settings.read<number>("child_reclaim_minutes");
    if (!(minutes > 0)) return [];
    return await this.reclaim(minutes);
  }

  async gc(): Promise<readonly string[]> {
    return await this.reclaim(null);
  }

  private async reclaim(minutes: number | null): Promise<readonly string[]> {
    const cutoff = minutes === null ? null : this.app.clock.now() - minutes * 60_000;

    const live = [...this.live.entries()];
    const rows = new Map<string, SessionRow>();
    for (const [id] of live) {
      const row = await this.host.row(id);
      if (row !== undefined) rows.set(id, row);
    }
    const parents = new Set<string>();
    for (const row of rows.values()) {
      if (row.lineage !== null) parents.add(row.lineage);
    }

    const reclaimed: string[] = [];
    for (const [id, promise] of live) {
      const row = rows.get(id);
      if (row === undefined || row.lineage === null) continue;
      if (parents.has(id)) continue;
      if (this.host.isAttended(id) || this.host.isHandingOff(id)) continue;
      const session = await this.host.liveIfAssembled(id, promise);
      if (session === undefined) continue;
      if (session.agent.state !== "idle") continue;
      if (cutoff !== null && session.lastActiveAt > cutoff) continue;
      await this.host.close(id);
      reclaimed.push(id);
    }
    return reclaimed;
  }

  async wake(id: string, options?: WakeOptions): Promise<Session> {
    const row = await this.host.row(id);
    if (row === undefined) {
      throw this.host.sessionMissing(
        id,
        'Cannot identify session "{session_id}": the store holds no such record, so it cannot be woken',
      );
    }

    const existing = this.live.get(id);
    if (existing !== undefined) return existing;

    const created: Promise<Session> = this.bootstrap(id, row, options).catch((cause: unknown) => {
      if (this.live.get(id) === created) this.host.forget(id);
      throw cause;
    });
    this.live.set(id, created);
    return created;
  }

  async restart(
    id: string,
    options?: { readonly tool_change?: ToolChangeMode },
  ): Promise<Session | undefined> {
    const trip = this.restartTrip(id, options);
    this.restarting.set(id, trip);
    try {
      return await trip;
    } finally {
      if (this.restarting.get(id) === trip) this.restarting.delete(id);
    }
  }

  private async restartTrip(
    id: string,
    options?: { readonly tool_change?: ToolChangeMode },
  ): Promise<Session | undefined> {
    const live = this.live.get(id);
    if (live === undefined) return undefined;

    const session = await this.host.liveIfAssembled(
      id,
      live,
      this.app.translator.t("there is no agent to rebuild from the new definition"),
    );
    if (session === undefined) return undefined;

    const queued = await this.app.store.sessionInbox.listBySession(id);

    const output_paused = session.agent.isInboxOutputPaused;
    const input_paused = session.agent.isInboxInputPaused;

    const closing = session.killAndWait();

    for (const entry of queued) await this.app.store.sessionInbox.insert(id, entry);
    await closing;

    const next = await this.wake(id, {
      gates: { output_paused, input_paused },
      queue: "caller",
      ...(options?.tool_change === undefined ? {} : { tool_change: options.tool_change }),
    });

    await next.restoreQueued(queued);
    return next;
  }

  async refreshModels(workspace_id?: string): Promise<number> {
    let refreshed = 0;
    for (const [id, live] of this.live) {
      const row = await this.host.row(id);

      if (row === undefined) continue;
      if (workspace_id !== undefined && row.workspace_id !== workspace_id) continue;
      const session = await this.host.liveIfAssembled(
        id,
        live,
        this.app.translator.t("its model cannot be refreshed (there is no agent to put it on)"),
      );
      if (session === undefined) continue;
      await this.app.settings.forWorkspace(row.workspace_id);
      let resolved: ResolvedModel;
      try {
        resolved = this.host.resolvedForRow(row, id);
      } catch (cause) {
        this.app.log.warn(
          this.app.translator.t(
            'Session "{id}" keeps the model it has: the current configuration cannot resolve it ({why})',
            {
              id,
              why: describe(cause),
            },
          ),
        );
        continue;
      }

      if (resolved.model_id !== row.model_id) continue;
      session.agent.model = resolved.model;
      session.agent.params = resolved.params;
      refreshed += 1;
    }
    return refreshed;
  }

  async reassemble(
    workspace_id?: string,
    options?: { readonly tool_change?: ToolChangeMode },
  ): Promise<number> {
    let seated = 0;
    for (const [id, live] of this.live) {
      const row = await this.host.row(id);

      if (row === undefined) continue;
      if (workspace_id !== undefined && row.workspace_id !== workspace_id) continue;
      const session = await this.host.liveIfAssembled(id, live);
      if (session === undefined) continue;
      const workspace = await this.app.workspaces.open(row.workspace_id);

      await this.app.settings.forWorkspace(row.workspace_id);

      const assembly = await workspace.assembly(this.assemblyRequest(row, session.agent.model));
      session.agent.tools.splice(0, session.agent.tools.length, ...assembly.tools);

      await this.applyToolChange(session, options?.tool_change);
      seated += 1;
    }
    return seated;
  }

  async closeAll(): Promise<readonly string[]> {
    this.host.stopReclaimTimer();
    this.host.resetAttendance();
    const ids = [...this.live.keys()];
    if (ids.length === 0) return [];

    const finished = new Set<string>();
    const closing = Promise.all(
      ids.map(async (id) => {
        try {
          await this.settleOne(id);
        } catch (cause) {
          this.app.log.error(
            this.app.translator.t('Session "{id}" did not settle on shutdown: {why}', {
              id,
              why: describe(cause),
            }),
          );
        } finally {
          finished.add(id);
        }
      }),
    );
    if (await within(closing, SESSION_SETTLE_BOUND_MS)) return [];

    const abandoned = ids.filter((id) => !finished.has(id));
    this.app.log.error(
      this.app.translator.t(
        "[shutdown] {count} session(s) did not settle within {bound} ms, abandoning them so that the host can exit: {ids}",
        {
          count: abandoned.length,
          bound: SESSION_SETTLE_BOUND_MS,
          ids: abandoned.join(this.app.translator.t(", ")),
        },
      ),
    );
    return abandoned;
  }

  private async settleOne(id: string): Promise<void> {
    const live = this.live.get(id);
    if (live === undefined) return;
    const session = await this.host.liveIfAssembled(id, live);
    if (session === undefined) {
      if (this.live.get(id) === live) this.host.forget(id);
      return;
    }

    session.agent.abort();

    await session.killAndWait({ keepQueue: true });
  }

  private async bootstrap(id: string, row: SessionRow, options?: WakeOptions): Promise<Session> {
    let stepAt = this.app.clock.now();
    const step = (name: string): void => {
      const now = this.app.clock.now();
      const took = now - stepAt;
      stepAt = now;
      logIfSlow(this.app.log, took, () =>
        this.app.translator.t('Waking session "{id}": step "{step}" took {ms} ms', {
          id,
          step: name,
          ms: took,
        }),
      );
    };
    await this.app.agents.refresh(row.agent_id);
    step("agents.refresh");

    await this.app.settings.forWorkspace(row.workspace_id);
    step("settings.forWorkspace");
    const resolved = this.host.resolvedForRow(row, id);
    step("resolveModel");
    const workspace = await this.app.workspaces.open(row.workspace_id);
    step("workspaces.open");
    const assembly = await workspace.assembly(this.assemblyRequest(row, resolved.model));
    step("assembly");

    const workspaceRow = await this.app.workspaces.row(row.workspace_id);
    let cwd = process.cwd();
    if (workspaceRow === undefined) {
      this.app.log.warn(
        this.app.translator.t(
          'Cannot resolve the workspace directory of session "{id}": its row points at no workspace, tools run in "{cwd}"',
          { id, cwd: process.cwd() },
        ),
      );
    } else {
      cwd = resolve(workspaceRow.cwd);
    }

    const frozen = await this.sessionToolsOf(id, assembly.tools);
    const session = new Session(
      {
        sessions: this.sessions,
        store: this.app.store,
        assets: this.app.assets,
        settings: this.app.settings,

        rows: this.app.rows,

        events: this.app.events,
        clock: this.app.clock,
        ids: this.app.ids,
        log: this.app.log,
        translator: this.app.translator,
      },
      id,
      cwd,
      resolved.model,

      resolved.params,
      assembly.tools,
      frozen.sent,
    );

    session.agent.use(this.app.pipelines.hooks());

    if (options?.queue === "caller") await session.restoreHistory();
    else await session.restore();
    step("restore");

    session.attach();

    await this.applyToolChange(session, options?.tool_change);

    session.agent.on("idle", () => {
      void this.reportAnswer(session).catch((cause: unknown) => {
        this.app.log.warn(
          this.app.translator.t('An answer of session "{id}" could not be posted: {why}', {
            id: session.id,
            why: describe(cause),
          }),
        );
      });
    });

    const gates = options?.gates;
    if (gates !== undefined) {
      if (gates.output_paused) session.agent.pauseInboxOutput();
      if (gates.input_paused) session.agent.pauseInboxInput();
    }

    void session.agent.start();

    await this.host.noteRuntime(id);
    step("attach+start");
    return session;
  }

  private async reportAnswer(session: Session): Promise<void> {
    const owner = (await this.host.row(session.id))?.lineage;
    if (owner === undefined || owner === null) return;

    if (this.host.isAttended(session.id) && this.app.settings.attend_silences_reply) return;

    const answer = lastAssistantAnswer(session.agent.messages);
    if (answer === null) return;

    if (this.reported.has(answer.id)) return;
    this.reported.add(answer.id);

    try {
      const sent = await this.host.post({ from: session.id, to: owner, content: answer.text });
      if (sent.ok) return;

      this.app.log.warn(
        this.app.translator.t(
          'An answer of session "{id}" was not delivered to its owner "{owner}": {why}',
          {
            id: session.id,
            owner,
            why: rejectWhyOf(sent.reason, this.app.translator.t),
          },
        ),
      );
    } catch (cause) {
      this.app.log.warn(
        this.app.translator.t('An answer of session "{id}" could not be posted: {why}', {
          id: session.id,
          why: describe(cause),
        }),
      );
    }
  }

  private async sessionToolsOf(session_id: string, live: readonly Tool[]): Promise<SessionTools> {
    const known = await this.app.store.sessionTools.get(session_id);
    if (known !== undefined) return known;
    const first: SessionTools = { sent: toolsRecordOf(live), told: toolsRecordOf(live) };
    await this.app.store.sessionTools.put(session_id, first);
    return first;
  }

  private async applyToolChange(session: Session, mode: ToolChangeMode = "hint"): Promise<void> {
    const live = toolsRecordOf(session.agent.tools);
    const record = await this.sessionToolsOf(session.id, session.agent.tools);

    if (mode === "refresh") {
      const sentChanged = JSON.stringify(record.sent) !== JSON.stringify(live);
      if (sentChanged) {
        session.agent.sent_tools.splice(0, session.agent.sent_tools.length, ...live);
      }
      if (sentChanged || JSON.stringify(record.told) !== JSON.stringify(live)) {
        await this.app.store.sessionTools.put(session.id, { sent: live, told: live });
      }
      return;
    }

    const diff = diffTools(record.told, live);
    if (diff === undefined) return;
    const message = toolsChangedMessage(diff);
    await this.app.store.sessionMessages.upsert(session.id, message);
    session.agent.append(message);
    await this.app.store.sessionTools.put(session.id, { sent: record.sent, told: live });
  }

  assemblyRequest(row: SessionRow, model: Model): AssemblyRequest {
    const definition = this.app.agents.get(row.agent_id);
    return {
      model: model.declaration,
      permissions: definition?.permissions ?? DENY_ALL,
      shape: row.lineage === null ? "human" : "child",
    };
  }

  async delete(id: string): Promise<DeletedSession> {
    let finishDelete!: () => void;
    const deletion = new Promise<void>((resolve) => {
      finishDelete = resolve;
    });
    this.deleting.set(id, deletion);
    try {
      return await deleteSession(this.app, this.host, id);
    } finally {
      finishDelete();
      if (this.deleting.get(id) === deletion) this.deleting.delete(id);
    }
  }
}

function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => resolve(false), ms);

    work.then(finish, finish);
  });
}
