import { resolve } from "node:path";

import { Agent, AgentNS, Message } from "@ai-zen/agents-core";
import type { Model } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { RowCells, RowCreationFacts } from "../../app/Rows.js";
import type { Translator } from "../../app/translator/index.js";
import type { AgentDefinitionRead } from "../agents/Agents.js";
import { emitFact } from "../../app/events.js";
import { hardLineOf } from "../guard/hardLine.js";
import { hoistsSystemMessages } from "../models/EndpointModel.js";
import {
  effectiveThinkingLevel,
  paramsOf,
  resolveModel,
  selectableLevelsOf,
  type ResolvedModel,
} from "../models/resolveModel.js";
import { describe, textOf } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import { assemble, type Rejection } from "../workspace/Assembly.js";
import { assetIdsOfMessages } from "../asset/Assets.js";
import { memoryMessage, sessionIdMessage } from "./memory.js";
import { promptMessages } from "./prompt.js";
import { Attendance } from "./attendance.js";
import { HandoffTickets } from "./handoffTicket.js";
import { PeerSessions } from "./peers.js";
import { SessionRuntime } from "./runtime.js";
import {
  historyOfSession,
  inboxOfSession,
  listSessionViews,
  openSession,
  sessionCostOf,
  viewOfSession,
} from "./queries.js";
import { releaseAssets as releaseCandidateAssets } from "./deletion.js";
import type {
  PeerSessionCreated,
  PeerSessionPosted,
  PeerSessionStatus,
  PeerSessionUpdated,
  PeerSessionWoken,
} from "./peers/names.js";
import {
  sessionWireRowOf,
  type SessionNameSource,
  type SessionRow,
  type SessionView,
  type SessionWireRow,
} from "./records.js";
import type { Session } from "./Session.js";
import { sessionWatch, type SessionWatchFrame } from "./watch.js";
import type { AsyncTaskRow } from "../async-tasks/records.js";
import { auto_title, retitle, type TitleDeps, type TitleOutcome } from "./title.js";
import type { ToolChangeMode } from "./tools.js";
import {
  sessionFrameOf,
  sessionUpdates,
  type SessionUpdateFrame,
  type WireInboxEntry,
} from "./updates.js";
import type { HandoffTicket } from "./handoffTicket.js";
export type { HandoffTicket } from "./handoffTicket.js";

export type SessionsDeps = Pick<
  App,
  | "store"
  | "clock"
  | "ids"
  | "log"
  | "fetch"
  | "workspaces"
  | "models"
  | "settings"
  | "agents"
  | "assets"
  | "forms"
  | "pipelines"
  | "rows"
  | "events"
  | "paths"
  | "sources"
  | "translator"
  | "asyncTasks"
  | "has"
  | "hasService"
>;

export interface SessionGates {
  readonly input_paused: boolean;
  readonly output_paused: boolean;
}

export interface SessionContext {
  readonly session_id: string;
  readonly workspace_id: string;
  readonly cwd: string;
  readonly agent_id: string;
  readonly model_id: string | null;
  readonly reasoning_level: string | null;
  readonly memory_file: string;
  readonly tools: string[];
  readonly skills: string[];
  readonly mcps: string[];
}

export interface WakeOptions {
  readonly gates?: SessionGates;
  readonly queue?: "ledger" | "caller";
  readonly tool_change?: ToolChangeMode;
}

export interface RowChange {
  readonly session_id: string;
  readonly row: SessionRow | null;
}

export interface SessionPatch {
  readonly name?: string;
  readonly name_source?: SessionNameSource;
  readonly pinned?: boolean;
  readonly model_id?: string;
  readonly reasoning_level?: string | null;
  readonly lineage?: string | null;
  readonly handoff_from?: string | null;
  readonly archived_at?: number | null;

  readonly ext?: {
    readonly key: string;
    readonly changes: Readonly<Record<string, unknown>>;
  };
}

function extBagWith(
  claims: readonly RowCells[],
  row: { readonly ext: Record<string, unknown> },
  bag: string,
  cells: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const claim = claims.find((one) => one.key === bag);
  if (claim === undefined) {
    throw new Error(
      `row extension "${bag}" is not registered: what is written will not reach the wire`,
    );
  }
  return { ...row.ext, [bag]: { ...claim.fold(row), ...cells } };
}

function seededExt(
  claims: readonly RowCells[],
  created: RowCreationFacts,
  seed: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Record<string, unknown> {
  const ext: Record<string, unknown> = {};
  for (const claim of claims) {
    const fromClaim = claim.defaults?.(created) ?? claim.fold({ ext: {} });
    ext[claim.key] = { ...fromClaim, ...(seed[claim.key] ?? {}) };
  }
  return ext;
}

export interface RunOnceRequest {
  readonly cwd: string;
  readonly agent_id: string;
  readonly content: AgentNS.MessageContent;
  readonly message_id?: string;
  readonly signal?: AbortSignal;
}

export interface Rewound {
  readonly content: AgentNS.MessageContent;
  readonly removed: number;
}

export interface SessionCost {
  readonly message_count: number;
  readonly asset_count: number;
}

export interface DeletedSession {
  readonly message_count: number;
  readonly asset_count: number;
  readonly inbox_count: number;
  readonly session_count: number;
}

export interface OpenedSession {
  readonly session: SessionView;
  readonly messages: AgentNS.Message[];
  readonly inbox: WireInboxEntry[];
}

export interface SessionGatesWrite {
  readonly input_paused?: boolean;
  readonly output_paused?: boolean;
}

const IDEMPOTENCY_KEY_MAX = 255;

const CHILD_RECLAIM_TICK_MS = 60_000;

export class Sessions {
  private readonly attendance: Attendance;

  private readonly handoffTickets: HandoffTickets;

  private readonly peers: PeerSessions;

  private readonly runtime: SessionRuntime;

  private readonly rowWatchers = new Map<string, Set<(row: SessionRow) => void>>();

  private readonly rowObservers = new Set<(change: RowChange) => void>();

  private readonly reclaimTimer: ReturnType<typeof setInterval>;

  constructor(private readonly app: SessionsDeps) {
    this.attendance = new Attendance((id) => this.noteAttended(id));
    this.handoffTickets = new HandoffTickets((id) => this.notifyRuntimeQuietly(id));
    this.peers = new PeerSessions(this.app, this);
    this.runtime = new SessionRuntime(this.app, this, this);
    this.reclaimTimer = setInterval(() => void this.reclaimIdle(), CHILD_RECLAIM_TICK_MS);
    this.reclaimTimer.unref?.();
  }

  dispose(): void {
    clearInterval(this.reclaimTimer);
  }

  async reclaimIdle(): Promise<readonly string[]> {
    return await this.runtime.reclaimIdle();
  }

  async gc(): Promise<readonly string[]> {
    return await this.runtime.gc();
  }

  get t(): Translator {
    return this.app.translator.t;
  }

  isHandingOff(id: string): boolean {
    return this.handoffTickets.isHandingOff(id);
  }

  isAttended(id: string): boolean {
    return this.attendance.isAttended(id);
  }

  async setAttended(id: string, attended: boolean, connection: AbortSignal): Promise<SessionView> {
    const row = await this.mustRow(id);
    if (attended) this.attendance.hold(row.id, connection);
    else this.attendance.release(row.id, connection);
    return await this.viewOf(row.id);
  }

  suppressesPersist(id: string): boolean {
    return this.handoffTickets.suppressesPersist(id);
  }

  beginHandoff(id: string): HandoffTicket {
    return this.handoffTickets.begin(id, this.app.translator.t);
  }

  endHandoff(id: string): void {
    this.handoffTickets.end(id);
  }

  cancelHandoff(id: string): boolean {
    return this.handoffTickets.cancel(id);
  }

  async row(id: string): Promise<SessionRow | undefined> {
    return await this.app.store.sessions.get(id);
  }

  async list(workspace_id?: string): Promise<SessionRow[]> {
    return workspace_id === undefined
      ? await this.app.store.sessions.list()
      : await this.app.store.sessions.listByWorkspace(workspace_id);
  }

  get(id: string): Promise<Session> | undefined {
    return this.runtime.get(id);
  }

  async liveOf(id: string, what?: string): Promise<Session | undefined> {
    return await this.runtime.liveOf(id, what);
  }

  async liveOrUndefined(id: string): Promise<Session | undefined> {
    const live = this.runtime.get(id);
    if (live === undefined) return undefined;
    try {
      return await live;
    } catch (cause) {
      this.app.log.warn(
        this.app.translator.t("会话「{session_id}」未能组装：{why}", {
          session_id: id,
          why: describe(cause),
        }),
      );
      return undefined;
    }
  }

  async liveIfAssembled(
    id: string,
    live: Promise<Session>,
    what?: string,
  ): Promise<Session | undefined> {
    try {
      return await live;
    } catch (cause) {
      if (what !== undefined) {
        const t = this.app.translator.t;
        this.app.log.warn(
          t("会话「{id}」未能组装，因此{what}：{why}", { id, what: t(what), why: describe(cause) }),
        );
      }
      return undefined;
    }
  }

  forget(id: string): void {
    this.runtime.drop(id);

    this.rowWatchers.delete(id);

    this.notifyRuntimeQuietly(id);
  }

  onRowChanged(id: string, listener: (row: SessionRow) => void): () => void {
    let listeners = this.rowWatchers.get(id);
    if (listeners === undefined) {
      listeners = new Set();
      this.rowWatchers.set(id, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = this.rowWatchers.get(id);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) this.rowWatchers.delete(id);
    };
  }

  watchRows(listener: (change: RowChange) => void): () => void {
    this.rowObservers.add(listener);
    return () => {
      this.rowObservers.delete(listener);
    };
  }

  announce(session_id: string, row: SessionRow | null): void {
    if (row !== null) {
      for (const listener of this.rowWatchers.get(session_id) ?? []) {
        try {
          listener(row);
        } catch (cause) {
          this.app.log.warn(
            this.app.translator.t("无法向会话「{session_id}」的一个行监听器报出行记录：{why}", {
              session_id,
              why: describe(cause),
            }),
          );
        }
      }
    }
    this.announceToWatchers(session_id, row, "行记录");
  }

  async noteRuntime(id: string): Promise<void> {
    const row = await this.row(id);
    if (row === undefined) return;
    this.announceToWatchers(id, row, "运行状态");
  }

  private notifyRuntimeQuietly(id: string): void {
    void this.noteRuntime(id).catch((cause: unknown) => {
      this.app.log.error(
        `Cannot announce the runtime state of session "${id}": ${describe(cause)}`,
      );
    });
  }

  clearAttendance(id: string): void {
    this.attendance.clear(id);
  }

  private noteAttended(id: string): void {
    void (async () => {
      const row = await this.row(id);
      if (row !== undefined) this.announce(id, row);
    })().catch((cause: unknown) => {
      this.app.log.error(`Cannot announce attendance of session "${id}": ${describe(cause)}`);
    });
  }

  async register(row: SessionRow): Promise<SessionRow> {
    await this.app.store.sessions.put(row);
    this.announce(row.id, row);
    return row;
  }

  private announceToWatchers(session_id: string, row: SessionRow | null, what: string): void {
    for (const listener of this.rowObservers) {
      try {
        listener({ session_id, row });
      } catch (cause) {
        this.app.log.warn(
          this.app.translator.t("无法向整张表的观察者报出会话「{session_id}」的{what}：{why}", {
            session_id,
            what: this.app.translator.t(what),
            why: describe(cause),
          }),
        );
      }
    }
  }

  async patch(id: string, changes: SessionPatch): Promise<SessionRow> {
    const row = await this.mustRow(id);
    const next: SessionRow = {
      ...row,
      name: changes.name ?? row.name,
      name_source: changes.name_source ?? row.name_source,
      pinned: changes.pinned ?? row.pinned,
      model_id: changes.model_id ?? row.model_id,

      reasoning_level:
        changes.reasoning_level === undefined ? row.reasoning_level : changes.reasoning_level,
      lineage: changes.lineage === undefined ? row.lineage : changes.lineage,
      handoff_from: changes.handoff_from === undefined ? row.handoff_from : changes.handoff_from,
      archived_at: changes.archived_at === undefined ? row.archived_at : changes.archived_at,

      ext:
        changes.ext === undefined
          ? row.ext
          : extBagWith(this.app.rows.claims("session"), row, changes.ext.key, changes.ext.changes),
      updated_at: this.app.clock.now(),
    };
    await this.app.store.sessions.put(next);

    const changed = changedCellsOf(row, next);
    if (changed.length > 0) {
      this.announce(next.id, next);
      emitFact(this.app.events, {
        name: "session.changed",
        session_id: next.id,
        changed: [...changed],
      });
    }
    return next;
  }

  async touch(id: string): Promise<void> {
    if ((await this.row(id)) === undefined) return;
    await this.patch(id, {});
  }

  async setModel(
    id: string,
    input: { model_id?: string; reasoning_level?: string | null },
  ): Promise<SessionRow> {
    if (input.model_id === undefined && input.reasoning_level === undefined) {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法更换会话「{session_id}」的模型：model_id 与 reasoning_level 均未提供",
          {
            session_id: id,
          },
        ),
        { entity: "session", session_id: id },
      );
    }

    const row = await this.mustRow(id);
    const resolved =
      input.model_id === undefined
        ? undefined
        : resolveModel(this.app, {
            session_model_id: input.model_id,
            agent_id: row.agent_id,

            provider_session_id: id,
          });

    const reasoning_level =
      input.reasoning_level === undefined
        ? resolved === undefined
          ? row.reasoning_level
          : null
        : this.checkedLevel(id, resolved?.model_id ?? row.model_id, input.reasoning_level);
    const next = await this.patch(id, {
      ...(resolved === undefined ? {} : { model_id: resolved.model_id }),
      reasoning_level,
    });
    const session = await this.liveOf(
      id,
      this.app.translator.t("没有可以挂上新模型的 agent（只改了行记录）"),
    );
    if (session !== undefined) {
      if (resolved !== undefined) session.agent.model = resolved.model;

      session.agent.params = paramsOf(
        effectiveThinkingLevel(this.app, row.agent_id, next.reasoning_level),
        next.model_id === null ? undefined : this.app.models.model(next.model_id)?.model,
        this.app.log,
        this.app.translator.t,
      );
    }
    return next;
  }

  private checkedLevel(
    session_id: string,
    model_id: string | null,
    level: string | null,
  ): string | null {
    if (level === null) return null;

    const { declared, selectable } = selectableLevelsOf(this.app, model_id);
    const params = { session_id, level, model_id: model_id ?? "" };
    if (declared.length === 0) {
      throw this.reasoningLevelError(
        "reasoning-level-unavailable",
        "无法为会话「{session_id}」设置 reasoning_level「{level}」：模型「{model_id}」未声明任何思考档位",
        params,
        { levels: declared, declared },
      );
    }
    if (!selectable.includes(level)) {
      if (declared.includes(level)) {
        throw this.reasoningLevelError(
          "reasoning-level-invalid",
          "无法为会话「{session_id}」设置 reasoning_level「{level}」：模型「{model_id}」声明了该档位，但内核不支持，请求无法携带。请更正模型 reasoning_levels 中的名称",
          params,
          { levels: selectable, declared },
        );
      }
      throw this.reasoningLevelError(
        "reasoning-level-invalid",
        "无法为会话「{session_id}」设置 reasoning_level「{level}」：模型「{model_id}」未声明该档位，已声明的档位为 {levels}",
        { ...params, levels: declared.join("、") },
        { levels: declared },
      );
    }
    return level;
  }

  private reasoningLevelError(
    code: "reasoning-level-unavailable" | "reasoning-level-invalid",
    message: string,
    params: Readonly<Record<string, string>>,
    extra: {
      readonly levels: readonly string[];
      readonly declared?: readonly string[];
    },
  ): HostError {
    const { session_id, level, model_id } = params;
    return new HostError(code, this.app.translator.t(message, params), {
      entity: "session",
      session_id,
      field: "reasoning_level",
      value: level,
      model_id,
      ...extra,
    });
  }

  titleInBackground(id: string): void {
    void auto_title(this.titleTarget, id);
  }

  private get titleTarget(): TitleDeps {
    return {
      sessions: this,
      store: this.app.store,
      models: this.app.models,
      settings: this.app.settings,
      agents: this.app.agents,
      assets: this.app.assets,
      clock: this.app.clock,
      ids: this.app.ids,
      log: this.app.log,
      translator: this.app.translator,
      fetch: this.app.fetch,
    };
  }

  async create(input: {
    workspace_id: string;
    agent_id?: string;
    model_id?: string;
    lineage?: string | null;
    system_prompt?: string;
  }): Promise<SessionRow> {
    await this.app.settings.forWorkspace(input.workspace_id);
    const agent = this.agentOf(input.agent_id, input.workspace_id);
    const scope = this.app.settings.scoped({ workspace_id: input.workspace_id });
    const resolved = resolveModel(this.app, {
      session_model_id: input.model_id ?? null,

      agent_id: agent.placeholder ? null : agent.agent_id,

      session_reasoning_level: null,

      settings: scope,
    });

    const system_prompt = textOf(input.system_prompt);

    if (system_prompt !== undefined) this.assertSystemPromptFits(resolved.model, resolved.model_id);
    const at = this.app.clock.now();
    const row: SessionRow = {
      id: this.app.ids.next(),
      workspace_id: input.workspace_id,
      name: new Date(at).toISOString(),
      name_source: "default",
      pinned: false,

      agent_id: agent.agent_id,
      model_id: resolved.model_id,
      reasoning_level: null,
      lineage: input.lineage ?? null,
      created_at: at,
      updated_at: at,

      ext: seededExt(this.app.rows.claims("session"), { lineage: input.lineage ?? null }, {}),
    };

    const created = await this.register(row);

    for (const message of promptMessages(
      this.app.agents.promptOf(agent.agent_id),
      this.app.log,
      this.app.translator.t,
    )) {
      await this.app.store.sessionMessages.upsert(created.id, message);
    }

    if (created.lineage === null) {
      await this.app.store.sessionMessages.upsert(
        created.id,
        memoryMessage(this.app.paths.memoryFile, this.app.log, this.app.translator.t),
      );
    }

    await this.app.store.sessionMessages.upsert(created.id, sessionIdMessage(created.id));

    if (system_prompt !== undefined) {
      await this.app.store.sessionMessages.upsert(
        created.id,
        clientSystemPromptMessage(system_prompt),
      );
    }

    emitFact(this.app.events, {
      name: "session.created",
      session_id: created.id,
      workspace_id: created.workspace_id,
    });
    return created;
  }

  private assertSystemPromptFits(model: Model, model_id: string): void {
    if (!hoistsSystemMessages(model)) return;
    throw new HostError(
      "input-invalid",
      this.app.translator.t(
        "本会话不支持 system_prompt：模型「{model_id}」将 system 消息提升到请求体顶层，历史中段的 system 消息无法保持原有位置",
        { model_id },
      ),
      { entity: "model", model_id, field: "system_prompt" },
    );
  }

  async ensureSystemPrompt(session: Session, system_prompt: string | undefined): Promise<void> {
    const text = textOf(system_prompt);
    if (text === undefined) return;
    const present = session.agent.messages.some(
      (message) => message.role === AgentNS.Role.System && message.content === text,
    );
    if (present) return;
    this.assertSystemPromptFits(session.agent.model, session.agent.model.id);
    const message = clientSystemPromptMessage(text);
    await this.app.store.sessionMessages.upsert(session.id, message);
    session.agent.messages.push(message);
  }

  private agentOf(
    named: string | undefined,
    workspace_id: string,
  ): { agent_id: string; placeholder: boolean } {
    const asked = textOf(named);
    if (asked !== undefined) return { agent_id: asked, placeholder: false };

    const configured = this.app.settings.scoped({ workspace_id }).default_agent;
    if (configured !== null && this.app.agents.get(configured) !== undefined) {
      return { agent_id: configured, placeholder: false };
    }

    const placeholder = this.app.ids.next();
    this.app.log.warn(
      configured === null
        ? this.app.translator.t(
            '创建会话时没有助手：配置中没有「default_agent」，因此该会话的行记录带着占位 id「{placeholder}」，唤醒后提示词为空、也没有任何权限。可以用 settings.set { key: "default_agent", value } 设置一个，之后创建的会话就会使用它',
            { placeholder },
          )
        : this.app.translator.t(
            "创建会话时没有助手：配置中的「default_agent」是「{configured}」，但没有任何助手定义的 id 是它，因此该会话的行记录带着占位 id「{placeholder}」，唤醒后提示词为空、也没有任何权限",
            { configured, placeholder },
          ),
    );
    return { agent_id: placeholder, placeholder: true };
  }

  async openPeerSession(input: {
    from: string;
    prompt: string;
    agent_id?: string;
    label?: string;
    cwd?: string;
  }): Promise<PeerSessionCreated> {
    return await this.peers.open(input);
  }

  async post(input: { from: string; to: string; content: string }): Promise<PeerSessionPosted> {
    return await this.peers.post(input);
  }

  async updateForPeer(input: {
    session_id: string;
    name?: string;
    lineage?: string | null;
  }): Promise<PeerSessionUpdated> {
    return await this.peers.update(input);
  }

  async statusOf(id: string): Promise<PeerSessionStatus> {
    return await this.peers.statusOf(id);
  }

  async wakeForPeer(input: {
    from: string;
    session_id: string;
    message?: string;
  }): Promise<PeerSessionWoken> {
    return await this.peers.wakeFor(input);
  }

  async wake(id: string, options?: WakeOptions): Promise<Session> {
    return await this.runtime.wake(id, options);
  }

  async restart(
    id: string,
    options?: { readonly tool_change?: ToolChangeMode },
  ): Promise<Session | undefined> {
    return await this.runtime.restart(id, options);
  }

  async refreshModels(workspace_id?: string): Promise<number> {
    return await this.runtime.refreshModels(workspace_id);
  }

  async reassemble(
    workspace_id?: string,
    options?: { readonly tool_change?: ToolChangeMode },
  ): Promise<number> {
    return await this.runtime.reassemble(workspace_id, options);
  }

  async closeAll(): Promise<readonly string[]> {
    return await this.runtime.closeAll();
  }

  stopReclaimTimer(): void {
    clearInterval(this.reclaimTimer);
  }

  resetAttendance(): void {
    this.attendance.reset();
  }

  async diagnostics(id: string): Promise<readonly Rejection[]> {
    const row = await this.row(id);
    if (row === undefined) {
      throw this.sessionMissing(id, "无法读取会话「{session_id}」的能力报告：存储中没有该记录");
    }
    await this.app.settings.forWorkspace(row.workspace_id);
    const model = this.resolvedForRow(row, id, false).model;
    const workspace = await this.app.workspaces.open(row.workspace_id);
    return (await workspace.assembly(this.runtime.assemblyRequest(row, model))).report;
  }

  async contextOf(id: string): Promise<SessionContext> {
    const row = await this.mustRow(id);
    const workspaceRow = await this.app.workspaces.row(row.workspace_id);
    await this.app.settings.forWorkspace(row.workspace_id);
    const model = this.resolvedForRow(row, id).model;
    const workspace = await this.app.workspaces.open(row.workspace_id);
    const assembly = await workspace.assembly(this.runtime.assemblyRequest(row, model));
    return {
      session_id: id,
      workspace_id: row.workspace_id,
      cwd: workspaceRow?.cwd ?? "",
      agent_id: row.agent_id,
      model_id: row.model_id,
      reasoning_level: row.reasoning_level,
      memory_file: this.app.paths.memoryFile,
      tools: [...assembly.allowed.tools],
      skills: [...assembly.allowed.skills],
      mcps: [...assembly.allowed.mcps],
    };
  }

  async rewind(id: string, message_id: string): Promise<Rewound> {
    const session =
      (await this.row(id)) === undefined
        ? undefined
        : await this.liveOf(id, this.app.translator.t("它的历史无法回退（没有持有历史的 agent）"));
    if (session === undefined) {
      throw this.sessionMissing(
        id,
        "无法撤回会话「{session_id}」的消息：该会话未在运行，请先唤醒该会话",
      );
    }
    const agent = session.agent;

    if (agent.state === "working") {
      throw new HostError(
        "session-busy",
        this.app.translator.t(
          "无法撤回会话「{session_id}」的消息：当前轮次仍在运行，请等待其结束",
          {
            session_id: id,
          },
        ),
        {
          entity: "session",
          session_id: id,
          reason: "working",
        },
      );
    }

    const at = agent.messages.findIndex((message) => message.id === message_id);
    const target = at < 0 ? undefined : agent.messages[at];
    if (target === undefined) {
      throw new HostError(
        "message-missing",
        this.app.translator.t(
          "无法撤回会话「{session_id}」的消息：历史中没有 id 为「{message_id}」的消息",
          { session_id: id, message_id },
        ),
        { entity: "message", session_id: id, message_id },
      );
    }
    if (target.role !== "user") {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法撤回会话「{session_id}」的消息：消息「{message_id}」是 {role} 消息，撤回点只能是用户消息",
          { session_id: id, message_id, role: target.role },
        ),
        { entity: "message", session_id: id, message_id, field: "message_id" },
      );
    }

    const content = target.content ?? "";

    const doomed = assetIdsOfMessages(agent.messages.slice(at));

    const removed = agent.rewind(message_id).length;

    await releaseCandidateAssets(this.app, this, new Set(doomed));
    return { content, removed };
  }

  async cost(id: string): Promise<SessionCost> {
    return await sessionCostOf(this.app, this, id);
  }

  async delete(id: string): Promise<DeletedSession> {
    return await this.runtime.delete(id);
  }

  running(id: string): Promise<Session> {
    const live = this.runtime.get(id);
    if (live === undefined) {
      throw this.sessionMissing(id, "无法识别会话「{session_id}」：该会话未在运行，请先唤醒该会话");
    }
    return live;
  }

  wireRowOf(row: SessionRow): SessionWireRow {
    return sessionWireRowOf(this.app.rows.claims("session"), row);
  }

  async setPinned(id: string, pinned?: boolean): Promise<SessionWireRow> {
    const row = await this.mustRow(id);
    return this.wireRowOf(await this.patch(id, { pinned: pinned ?? !row.pinned }));
  }

  async inboxOf(id: string): Promise<WireInboxEntry[]> {
    return await inboxOfSession(this.app, this, id);
  }

  async clearInbox(id: string): Promise<number> {
    if ((await this.row(id)) === undefined) {
      throw this.sessionMissing(id, "无法清空会话「{session_id}」的排队区：存储中没有该记录");
    }
    const session = await this.liveOf(
      id,
      this.app.translator.t("它手上的排队区无法清空（已存储的行记录本来也要清掉）"),
    );
    if (session === undefined) return await this.app.store.sessionInbox.clear(id);
    return await session.clearInbox();
  }

  async setGates(id: string, gates: SessionGatesWrite): Promise<SessionView> {
    if (gates.input_paused === undefined && gates.output_paused === undefined) {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法修改会话「{session_id}」的开关：input_paused 与 output_paused 均未提供",
          {
            session_id: id,
          },
        ),
        { entity: "session", session_id: id },
      );
    }
    const session = await this.running(id);

    if (gates.input_paused !== undefined) {
      if (gates.input_paused) session.agent.pauseInboxInput();
      else session.agent.resumeInboxInput();
    }
    if (gates.output_paused !== undefined) {
      if (gates.output_paused) session.agent.pauseInboxOutput();
      else session.agent.resumeInboxOutput();
    }
    return await this.viewOf(id);
  }

  async continueRun(id: string): Promise<SessionView> {
    const session = await this.running(id);
    session.agent.resumeInboxOutput();
    return await this.viewOf(id);
  }

  async open(id: string): Promise<OpenedSession> {
    return await openSession(this.app, this, id);
  }

  async retitle(id: string): Promise<TitleOutcome> {
    return await retitle(this.titleTarget, id);
  }

  async runOnce(request: RunOnceRequest): Promise<{ messages: AgentNS.Message[] }> {
    const cwd = resolve(request.cwd);

    const read = readOrThrow(
      request.agent_id,
      await this.app.agents.refresh(request.agent_id),
      this.app.translator.t,
    );
    const definition = read.definition;

    const settings = await this.app.settings.forCwd(cwd);
    const resolved = resolveModel(this.app, { agent_id: request.agent_id, settings });

    await this.discoverSources(cwd);
    const assembly = assemble(this.app, {
      cwd,
      model: resolved.model.declaration,

      permissions: definition.permissions,
      shape: "one-shot",
    });

    const agent = new Agent({
      model: resolved.model,
      params: resolved.params,

      messages: read.messages,

      tools: [...assembly.tools],
      lifetime: "one-shot",

      cwd,

      aborted_strategy: settings.aborted_strategy,
    });

    const guardLine = definition.guard_threshold;
    if (guardLine !== undefined) {
      agent.use(hardLineOf(guardLine, this.app.translator.at({ cwd })));
    }
    const messages = await agent.runOnce(
      {
        content: request.content,

        priority: "high",
        source: { kind: "user" },
        ...(request.message_id === undefined ? {} : { message_id: request.message_id }),
      },
      request.signal === undefined ? undefined : { signal: request.signal },
    );

    return { messages };
  }

  private async discoverSources(cwd: string): Promise<void> {
    for (const source of this.app.sources.list()) {
      try {
        await source.discover(cwd);
      } catch (cause) {
        this.app.log.warn(
          this.app.translator.t("来源「{source}」未能发现「{cwd}」：{why}；已跳过", {
            source: source.id,
            cwd,
            why: describe(cause),
          }),
        );
      }
    }
  }

  async viewOf(id: string): Promise<SessionView> {
    return await viewOfSession(this.app, this, id);
  }

  async listViews(workspace_id?: string): Promise<SessionView[]> {
    return await listSessionViews(this.app, this, workspace_id);
  }

  async historyOf(id: string, after?: string): Promise<AgentNS.Message[]> {
    return await historyOfSession(this.app, this, id, after);
  }

  async createIn(
    workspace_id: string,
    input: { readonly agent_id?: string; readonly system_prompt?: string } = {},
  ): Promise<SessionWireRow> {
    if ((await this.app.workspaces.row(workspace_id)) === undefined) {
      throw new HostError(
        "workspace-missing",
        this.app.translator.t("无法在项目「{workspace_id}」中创建会话：存储中没有该记录", {
          workspace_id,
        }),
        { entity: "workspace", workspace_id },
      );
    }

    await this.app.settings.forWorkspace(workspace_id);
    return sessionWireRowOf(
      this.app.rows.claims("session"),
      await this.create({
        workspace_id,
        ...(input.agent_id === undefined ? {} : { agent_id: input.agent_id }),
        ...(input.system_prompt === undefined ? {} : { system_prompt: input.system_prompt }),
      }),
    );
  }

  async rename(id: string, name: string): Promise<SessionWireRow> {
    const trimmed = name.trim();
    if (trimmed === "") {
      throw new HostError(
        "input-invalid",
        this.app.translator.t("无法修改会话「{session_id}」的名称：提供的名称为空", {
          session_id: id,
        }),
        {
          entity: "session",
          session_id: id,
          field: "name",
          value: name,
        },
      );
    }
    return sessionWireRowOf(
      this.app.rows.claims("session"),
      await this.patch(id, { name: trimmed, name_source: "user" }),
    );
  }

  async pushInto(
    id: string,
    input: {
      readonly content: AgentNS.MessageContent;
      readonly idempotency_key?: string;
      readonly priority?: "high" | "low";
      readonly source?: string;
    },
  ): Promise<{ session_id: string; message_id: string }> {
    const { idempotency_key, source } = input;
    if (
      idempotency_key !== undefined &&
      (idempotency_key.length === 0 || idempotency_key.length > IDEMPOTENCY_KEY_MAX)
    ) {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法向会话「{session_id}」投递消息：idempotency_key 长度为 {length} 个字符，仅接受 1 到 {max} 个字符",
          { session_id: id, length: idempotency_key.length, max: IDEMPOTENCY_KEY_MAX },
        ),
        { entity: "session", session_id: id, field: "idempotency_key" },
      );
    }

    if (source === "") {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法向会话「{session_id}」投递消息：source 为空字符串；该字段可以不提供，或提供非空标签",
          { session_id: id },
        ),
        { entity: "session", session_id: id, field: "source" },
      );
    }
    const session = await this.running(id);
    const delivered = await session.push({
      content: input.content,
      ...(idempotency_key === undefined ? {} : { idempotency_key }),
      ...(input.priority === undefined ? {} : { priority: input.priority }),

      ...(source === undefined ? {} : { source: { kind: "system", label: source } }),
    });
    return { session_id: session.id, message_id: delivered.message_id };
  }

  async cancel(id: string): Promise<void> {
    (await this.running(id)).agent.abort();
  }

  async close(id: string): Promise<void> {
    const session = await this.liveOf(id, this.app.translator.t("它没有 agent 可以停掉"));
    if (session !== undefined) await session.killAndWait();
    this.clearAttendance(id);
  }

  async resume(id: string, system_prompt?: string): Promise<Session> {
    const session = await this.wake(id);
    await this.ensureSystemPrompt(session, system_prompt);
    return session;
  }

  async *watchAll(): AsyncIterable<SessionWatchFrame> {
    yield* sessionWatch({ sessions: this, rows: this.app.rows });
  }

  async *updatesOf(id: string): AsyncIterable<SessionUpdateFrame> {
    const claims = this.app.rows.claims("session");
    let session = await this.running(id);
    for (;;) {
      yield* sessionUpdates(session, id, () => this.asyncTasksOf(id));

      const trip = this.runtime.restartingOf(id);
      if (trip !== undefined) await trip.catch(() => undefined);
      const deletion = this.runtime.deletingOf(id);
      if (deletion !== undefined) await deletion;
      const settled = await this.liveOf(id);

      // 同一个 Session 不算后继
      const next = settled === session ? undefined : settled;
      const frame = sessionFrameOf(
        id,
        claims,
        await this.row(id),
        next,
        this.isAttended(id),
        this.app.log,
      );
      if (frame !== undefined) yield frame;
      if (next === undefined) return;
      session = next;
    }
  }

  private asyncTasksOf(session_id: string): AsyncTaskRow[] {
    return this.app.hasService("asyncTasks") ? this.app.asyncTasks.tasksOf(session_id) : [];
  }

  private async mustRow(id: string): Promise<SessionRow> {
    const row = await this.row(id);
    if (row === undefined) {
      throw this.sessionMissing(id, "无法修改会话「{session_id}」：存储中没有该记录");
    }
    return row;
  }

  sessionMissing(id: string, message: string): HostError {
    return new HostError("session-missing", this.app.translator.t(message, { session_id: id }), {
      entity: "session",
      session_id: id,
    });
  }

  resolvedForRow(
    row: SessionRow,
    provider_session_id?: string,
    withReasoning = true,
  ): ResolvedModel {
    return resolveModel(this.app, {
      session_model_id: row.model_id,
      ...(withReasoning ? { session_reasoning_level: row.reasoning_level } : {}),
      agent_id: row.agent_id,
      ...(provider_session_id === undefined ? {} : { provider_session_id }),
      settings: this.app.settings.scoped({ workspace_id: row.workspace_id }),
    });
  }
}

const CLIENT_PROMPT_SOURCE_LABEL = "客户端提示词";

function clientSystemPromptMessage(text: string): AgentNS.Message {
  return new Message({
    role: AgentNS.Role.System,
    content: text,
    status: AgentNS.MessageStatus.Completed,
    hidden: true,
    source: { kind: "system", label: CLIENT_PROMPT_SOURCE_LABEL },
  });
}

function changedCellsOf(before: SessionRow, after: SessionRow): string[] {
  const changed: string[] = [];
  if (before.name !== after.name) changed.push("name");
  if (before.name_source !== after.name_source) changed.push("name_source");
  if (before.pinned !== after.pinned) changed.push("pinned");
  if (before.model_id !== after.model_id) changed.push("model_id");
  if (before.reasoning_level !== after.reasoning_level) changed.push("reasoning_level");
  if (before.workspace_id !== after.workspace_id) changed.push("workspace_id");
  if (before.agent_id !== after.agent_id) changed.push("agent_id");
  if (before.lineage !== after.lineage) changed.push("lineage");
  if (before.handoff_from !== after.handoff_from) changed.push("handoff_from");
  if (before.archived_at !== after.archived_at) changed.push("archived_at");
  if (JSON.stringify(before.ext) !== JSON.stringify(after.ext)) changed.push("ext");
  return changed;
}

function readOrThrow(
  agent_id: string,
  read: AgentDefinitionRead | undefined,
  t: Translator,
): AgentDefinitionRead {
  if (read === undefined) {
    throw new HostError(
      "agent-missing",
      t("无法一次性运行：数据根上没有 id 为「{agent_id}」的助手定义", {
        agent_id,
      }),
      { entity: "agent", agent_id },
    );
  }
  return read;
}
