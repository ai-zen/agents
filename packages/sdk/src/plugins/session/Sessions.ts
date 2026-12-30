import { resolve } from "node:path";

import { Agent, AgentError, AgentNS, Message } from "@ai-zen/agents-core";
import type { Model, Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { RowCells, RowCreationFacts } from "../../app/Rows.js";
import type { Translator } from "../../app/translator/index.js";
import type { AgentDefinitionRead } from "../agents/Agents.js";
import { DENY_ALL } from "../agents/Permissions.js";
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
import { assemble, type AssemblyRequest, type Rejection } from "../workspace/Assembly.js";
import type { MessageRow } from "../../store/Store.js";
import { lastAssistantAnswer, lastAssistantExcerpt } from "./excerpt.js";
import { memoryMessage, sessionIdMessage } from "./memory.js";
import { promptMessages } from "./prompt.js";
import type {
  PeerSessionCreated,
  PeerSessionPosted,
  PeerSessionSendRejectReason,
  PeerSessionStatus,
  PeerSessionUpdated,
  PeerSessionUpdateRejectReason,
  PeerSessionWoken,
} from "./peers/names.js";
import {
  sessionViewOf,
  sessionWireRowOf,
  type SessionNameSource,
  type SessionRow,
  type SessionView,
  type SessionWireRow,
} from "./records.js";
import { resolveSession } from "./resolve.js";
import { Session } from "./Session.js";
import { sessionWatch, type SessionWatchFrame } from "./watch.js";
import type { AsyncTaskRow } from "../async-tasks/records.js";
import { auto_title, retitle, type TitleDeps, type TitleOutcome } from "./title.js";
import {
  diffTools,
  toolsChangedMessage,
  toolsRecordOf,
  type SessionTools,
  type ToolChangeMode,
} from "./tools.js";
import {
  blocksOf,
  inboxEntriesOf,
  sessionFrameOf,
  sessionUpdates,
  type SessionUpdateFrame,
  type WireInboxEntry,
} from "./updates.js";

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
  | "notices"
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

export type SessionIdLookup =
  | { readonly kind: "ok"; readonly id: string }
  | { readonly kind: "missing" }
  | { readonly kind: "ambiguous"; readonly ids: readonly string[] };

export interface HandoffTicket {
  readonly signal: AbortSignal;
}

interface HandoffEntry {
  readonly controller: AbortController;
}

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

const SLOW_STEP_MS = 1_000;

const SESSION_ID_PREFIX_MIN = 8;

function wireMessageOf(row: MessageRow): AgentNS.Message {
  const { key, ...message } = row;
  return message;
}

function assetIdsIn(messages: readonly { content?: AgentNS.MessageContent }[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const block of blocksOf(message.content)) {
      if (block.type === "asset") ids.add(block.asset_id);
    }
  }
  return ids;
}

export class Sessions {
  private readonly live = new Map<string, Promise<Session>>();

  private readonly restarting = new Map<string, Promise<Session | undefined>>();

  private readonly reported = new Set<string>();

  private readonly handing = new Map<string, HandoffEntry>();

  private readonly attendants = new Map<string, Set<AbortSignal>>();

  private readonly attendedBy = new Map<AbortSignal, Set<string>>();

  private readonly rowWatchers = new Map<string, Set<(row: SessionRow) => void>>();

  private readonly rowObservers = new Set<(change: RowChange) => void>();

  private readonly deleting = new Map<string, Promise<void>>();

  private readonly reclaimTimer: ReturnType<typeof setInterval>;

  constructor(private readonly app: SessionsDeps) {
    this.reclaimTimer = setInterval(() => void this.reclaimIdle(), CHILD_RECLAIM_TICK_MS);
    this.reclaimTimer.unref?.();
  }

  dispose(): void {
    clearInterval(this.reclaimTimer);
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
      const row = await this.row(id);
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
      if (this.isAttended(id) || this.isHandingOff(id)) continue;
      const session = await this.liveIfAssembled(id, promise);
      if (session === undefined) continue;
      if (session.agent.state !== "idle") continue;
      if (cutoff !== null && session.lastActiveAt > cutoff) continue;
      await this.close(id);
      reclaimed.push(id);
    }
    return reclaimed;
  }

  get t(): Translator {
    return this.app.translator.t;
  }

  isHandingOff(id: string): boolean {
    return this.handing.has(id);
  }

  isAttended(id: string): boolean {
    const holders = this.attendants.get(id);
    return holders !== undefined && holders.size > 0;
  }

  async setAttended(id: string, attended: boolean, connection: AbortSignal): Promise<SessionView> {
    const row = await this.mustRow(id);
    if (attended) this.holdAttendant(row.id, connection);
    else this.releaseAttendant(row.id, connection);
    return await this.viewOf(row.id);
  }

  suppressesPersist(id: string): boolean {
    return this.handing.has(id);
  }

  beginHandoff(id: string): HandoffTicket {
    if (this.handing.has(id)) {
      throw new HostError(
        "handoff-in-progress",
        this.app.translator.t("会话「{session_id}」正在交接：请在本次交接完成后重试", {
          session_id: id,
        }),
        {
          entity: "session",
          session_id: id,
          reason: "handoff-in-progress",
        },
      );
    }
    const entry: HandoffEntry = { controller: new AbortController() };
    this.handing.set(id, entry);

    this.notifyRuntimeQuietly(id);
    return { signal: entry.controller.signal };
  }

  endHandoff(id: string): void {
    this.handing.delete(id);
    this.notifyRuntimeQuietly(id);
  }

  cancelHandoff(id: string): boolean {
    const entry = this.handing.get(id);
    if (entry === undefined) return false;

    this.handing.delete(id);

    this.notifyRuntimeQuietly(id);
    entry.controller.abort();
    return true;
  }

  async row(id: string): Promise<SessionRow | undefined> {
    return await this.app.store.sessions.get(id);
  }

  async resolveId(id: string): Promise<SessionIdLookup> {
    if ((await this.row(id)) !== undefined) return { kind: "ok", id };
    if (id.length < SESSION_ID_PREFIX_MIN) return { kind: "missing" };
    const matched = (await this.app.store.sessions.list())
      .map((row) => row.id)
      .filter((one) => one.startsWith(id));
    if (matched.length === 1) return { kind: "ok", id: matched[0]! };
    if (matched.length > 1) return { kind: "ambiguous", ids: matched };
    return { kind: "missing" };
  }

  async list(workspace_id?: string): Promise<SessionRow[]> {
    return workspace_id === undefined
      ? await this.app.store.sessions.list()
      : await this.app.store.sessions.listByWorkspace(workspace_id);
  }

  get(id: string): Promise<Session> | undefined {
    return this.live.get(id);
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
    this.live.delete(id);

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

  private announce(session_id: string, row: SessionRow | null): void {
    if (row !== null) {
      for (const listener of this.rowWatchers.get(session_id) ?? []) {
        try {
          listener(row);
        } catch (cause) {
          this.app.log.warn(
            this.app.translator.t("无法向会话「{session_id}」的一个行监听器报出行记录：{why}", {
              session_id,
              why: cause instanceof Error ? cause.message : String(cause),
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
        `Cannot announce the runtime state of session "${id}": ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
    });
  }

  private holdAttendant(id: string, connection: AbortSignal): void {
    if (connection.aborted) return;
    let holders = this.attendants.get(id);
    const before = holders?.size ?? 0;
    if (holders === undefined) {
      holders = new Set();
      this.attendants.set(id, holders);
    }
    holders.add(connection);
    let held = this.attendedBy.get(connection);
    if (held === undefined) {
      held = new Set();
      this.attendedBy.set(connection, held);
      connection.addEventListener("abort", () => this.dropConnection(connection), { once: true });
    }
    held.add(id);
    if (before === 0) this.noteAttended(id);
  }

  private releaseAttendant(id: string, connection: AbortSignal): void {
    const holders = this.attendants.get(id);
    if (holders === undefined || !holders.delete(connection)) return;
    const held = this.attendedBy.get(connection);
    held?.delete(id);
    if (held !== undefined && held.size === 0) this.attendedBy.delete(connection);
    if (holders.size === 0) {
      this.attendants.delete(id);
      this.noteAttended(id);
    }
  }

  private dropConnection(connection: AbortSignal): void {
    const held = this.attendedBy.get(connection);
    if (held === undefined) return;
    this.attendedBy.delete(connection);
    for (const id of held) {
      const holders = this.attendants.get(id);
      if (holders === undefined || !holders.delete(connection)) continue;
      if (holders.size === 0) {
        this.attendants.delete(id);
        this.noteAttended(id);
      }
    }
  }

  private clearAttendance(id: string): void {
    const holders = this.attendants.get(id);
    if (holders === undefined) return;
    this.attendants.delete(id);
    for (const connection of holders) {
      const held = this.attendedBy.get(connection);
      if (held === undefined) continue;
      held.delete(id);
      if (held.size === 0) this.attendedBy.delete(connection);
    }
    this.noteAttended(id);
  }

  private noteAttended(id: string): void {
    void (async () => {
      const row = await this.row(id);
      if (row !== undefined) this.announce(id, row);
    })().catch((cause: unknown) => {
      this.app.log.error(
        `Cannot announce attendance of session "${id}": ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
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
            why: cause instanceof Error ? cause.message : String(cause),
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
    const live = this.live.get(id);
    if (live !== undefined) {
      const session = await this.liveIfAssembled(
        id,
        live,
        this.app.translator.t("没有可以挂上新模型的 agent（只改了行记录）"),
      );
      if (session === undefined) return next;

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
    if (declared.length === 0) {
      throw new HostError(
        "reasoning-level-unavailable",
        this.app.translator.t(
          "无法为会话「{session_id}」设置 reasoning_level「{level}」：模型「{model_id}」未声明任何思考档位",
          { session_id, level, model_id: model_id ?? "" },
        ),
        {
          entity: "session",
          session_id,
          field: "reasoning_level",
          value: level,
          model_id,
          levels: declared,
        },
      );
    }
    if (!selectable.includes(level)) {
      if (declared.includes(level)) {
        throw new HostError(
          "reasoning-level-invalid",
          this.app.translator.t(
            "无法为会话「{session_id}」设置 reasoning_level「{level}」：模型「{model_id}」声明了该档位，但内核不支持，请求无法携带。请更正模型 reasoning_levels 中的名称",
            { session_id, level, model_id: model_id ?? "" },
          ),
          {
            entity: "session",
            session_id,
            field: "reasoning_level",
            value: level,
            model_id,
            levels: selectable,
            declared,
          },
        );
      }
      throw new HostError(
        "reasoning-level-invalid",
        this.app.translator.t(
          "无法为会话「{session_id}」设置 reasoning_level「{level}」：模型「{model_id}」未声明该档位，已声明的档位为 {levels}",
          { session_id, level, model_id: model_id ?? "", levels: declared.join("、") },
        ),
        {
          entity: "session",
          session_id,
          field: "reasoning_level",
          value: level,
          model_id,
          levels: declared,
        },
      );
    }
    return level;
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
    const opener = await this.row(input.from);

    if (opener === undefined) return { ok: false, reason: "no-caller" };
    if (input.agent_id !== undefined && this.app.agents.get(input.agent_id) === undefined) {
      return { ok: false, reason: "agent-missing" };
    }

    const workspace_id =
      input.cwd === undefined
        ? opener.workspace_id
        : await this.peerWorkspaceOf(opener.workspace_id, input.cwd);
    if (workspace_id === undefined) return { ok: false, reason: "workspace-missing" };

    const agent_id =
      input.agent_id ??
      (this.app.agents.get(opener.agent_id) === undefined ? undefined : opener.agent_id);

    let row: SessionRow;

    await this.app.settings.forWorkspace(workspace_id);
    try {
      row = await this.create({
        workspace_id,
        ...(agent_id === undefined ? {} : { agent_id }),
        lineage: input.from,
      });
    } catch (cause) {
      const rejected = unresolvedModel(cause);
      if (rejected === undefined) throw cause;
      return { ok: false, reason: rejected };
    }

    const named =
      input.label === undefined
        ? row
        : await this.patch(row.id, { name: input.label, name_source: "user" });

    await this.wake(row.id);
    const sent = await this.post({ from: input.from, to: row.id, content: input.prompt });
    if (!sent.ok) {
      this.app.log.warn(
        this.app.translator.t("对等会话「{id}」已创建，但发给它的那一句没有投递成功：{why}", {
          id: row.id,
          why: rejectWhyOf(sent.reason, this.app.translator.t),
        }),
      );
    }

    return { ok: true, session_id: row.id, label: named.name };
  }

  private async peerWorkspaceOf(
    openerWorkspaceId: string,
    cwd: string,
  ): Promise<string | undefined> {
    const base = (await this.app.workspaces.row(openerWorkspaceId))?.cwd;
    try {
      const row = await this.app.workspaces.ensure(
        base === undefined ? resolve(cwd) : resolve(base, cwd),
      );
      return row.id;
    } catch (cause) {
      if (cause instanceof HostError && cause.code === "cwd-not-directory") return undefined;
      throw cause;
    }
  }

  async post(input: { from: string; to: string; content: string }): Promise<PeerSessionPosted> {
    if ((await this.row(input.to)) === undefined) return { ok: false, reason: "gone" };
    const live = this.live.get(input.to);
    if (live === undefined) return { ok: false, reason: "dead" };

    const session = await this.liveIfAssembled(input.to, live);
    if (session === undefined) return { ok: false, reason: "dead" };

    const label = (await this.row(input.from))?.name ?? input.from;
    try {
      await session.push({
        content: input.content,
        priority: "high",
        source: { kind: "agent", label },
      });
    } catch (cause) {
      const refused = refusalOf(cause);
      if (refused === undefined) throw cause;
      return { ok: false, reason: refused };
    }

    return { ok: true, owned: (await this.row(input.to))?.lineage === input.from };
  }

  async updateForPeer(input: {
    session_id: string;
    name?: string;
    lineage?: string | null;
  }): Promise<PeerSessionUpdated> {
    const row = await this.row(input.session_id);
    if (row === undefined) return { found: false };
    if (input.name === undefined && input.lineage === undefined) {
      return { found: true, ok: false, reason: "nothing-to-update" };
    }
    const lineage = input.lineage;
    if (lineage !== undefined && lineage !== null) {
      const refused = await this.refusedLineage(input.session_id, lineage);
      if (refused !== undefined) return { found: true, ok: false, reason: refused };
    }
    const patched = await this.patch(input.session_id, {
      ...(input.name === undefined ? {} : { name: input.name, name_source: "user" }),
      ...(input.lineage === undefined ? {} : { lineage: input.lineage }),
    });
    return {
      found: true,
      ok: true,
      session_id: patched.id,
      name: patched.name,
      lineage: patched.lineage,
    };
  }

  private async refusedLineage(
    session_id: string,
    lineage: string,
  ): Promise<PeerSessionUpdateRejectReason | undefined> {
    if (lineage === session_id) return "lineage-self";
    if ((await this.row(lineage)) === undefined) return "lineage-missing";
    const seen = new Set<string>();
    let current: string | null = lineage;
    while (current !== null && !seen.has(current)) {
      if (current === session_id) return "lineage-cycle";
      seen.add(current);
      current = (await this.row(current))?.lineage ?? null;
    }
    return undefined;
  }

  async statusOf(id: string): Promise<PeerSessionStatus> {
    const row = await this.row(id);
    if (row === undefined) return { found: false, status: null };

    const live = this.live.get(id);
    if (live === undefined) return await this.storedStatus(row);

    const session = await this.liveIfAssembled(id, live);
    if (session === undefined) return await this.storedStatus(row);

    return {
      found: true,

      status: session.agent.state,
      alive: true,
      label: row.name,
      lastMessage: lastAssistantExcerpt(session.agent.messages),
    };
  }

  private async storedStatus(row: SessionRow): Promise<PeerSessionStatus> {
    return {
      found: true,
      status: null,
      alive: false,
      label: row.name,
      lastMessage: lastAssistantExcerpt(await this.app.store.sessionMessages.listBySession(row.id)),
    };
  }

  async wakeForPeer(input: {
    from: string;
    session_id: string;
    message?: string;
  }): Promise<PeerSessionWoken> {
    const row = await this.row(input.session_id);
    if (row === undefined) return { found: false };
    try {
      await this.wake(input.session_id);
    } catch (cause) {
      const rejected = unresolvedModel(cause);
      if (rejected === undefined) throw cause;
      return { found: true, label: row.name, delivered: false, reason: rejected };
    }

    const label = (await this.row(input.session_id))?.name ?? input.session_id;
    const delivered =
      input.message === undefined
        ? false
        : (await this.post({ from: input.from, to: input.session_id, content: input.message })).ok;
    return { found: true, label, delivered };
  }

  async wake(id: string, options?: WakeOptions): Promise<Session> {
    const row = await this.row(id);
    if (row === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法识别会话「{session_id}」：存储中没有该记录，无法唤醒", {
          session_id: id,
        }),
        {
          entity: "session",
          session_id: id,
        },
      );
    }

    const existing = this.live.get(id);
    if (existing !== undefined) return existing;

    const created: Promise<Session> = this.bootstrap(id, row, options).catch((cause: unknown) => {
      if (this.live.get(id) === created) this.forget(id);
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

    const session = await this.liveIfAssembled(
      id,
      live,
      this.app.translator.t("无法按新定义重建它的 agent"),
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

  async applyInterruptStrategies(): Promise<number> {
    let applied = 0;
    for (const [id, live] of this.live) {
      const session = await this.liveIfAssembled(id, live);
      if (session === undefined) continue;

      const row = await this.row(id);
      if (row === undefined) continue;
      const settings = await this.app.settings.forWorkspace(row.workspace_id);
      session.agent.aborted_strategy = settings.aborted_strategy;
      applied += 1;
    }
    return applied;
  }

  async refreshModels(workspace_id?: string): Promise<number> {
    let refreshed = 0;
    for (const [id, live] of this.live) {
      const row = await this.row(id);

      if (row === undefined) continue;
      if (workspace_id !== undefined && row.workspace_id !== workspace_id) continue;
      const session = await this.liveIfAssembled(
        id,
        live,
        this.app.translator.t("它所用的模型无法刷新（没有可以挂上模型的 agent）"),
      );
      if (session === undefined) continue;
      await this.app.settings.forWorkspace(row.workspace_id);
      let resolved: ResolvedModel;
      try {
        resolved = resolveModel(this.app, {
          session_model_id: row.model_id,

          session_reasoning_level: row.reasoning_level,
          agent_id: row.agent_id,
          provider_session_id: id,
          settings: this.app.settings.scoped({ workspace_id: row.workspace_id }),
        });
      } catch (cause) {
        this.app.log.warn(
          this.app.translator.t("会话「{id}」保留它手上的模型：当前配置无法解析它（{why}）", {
            id,
            why: describe(cause),
          }),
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
      const row = await this.row(id);

      if (row === undefined) continue;
      if (workspace_id !== undefined && row.workspace_id !== workspace_id) continue;
      const session = await this.liveIfAssembled(id, live);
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
    clearInterval(this.reclaimTimer);
    this.attendants.clear();
    this.attendedBy.clear();
    const ids = [...this.live.keys()];
    if (ids.length === 0) return [];

    const finished = new Set<string>();
    const closing = Promise.all(
      ids.map(async (id) => {
        try {
          await this.settleOne(id);
        } catch (cause) {
          this.app.log.error(
            this.app.translator.t("会话「{id}」在关闭时没有收完：{why}", {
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
        "[shutdown] {count} 个会话在 {bound} ms 内没有收完，现将它们抛弃以便宿主退出：{ids}",
        { count: abandoned.length, bound: SESSION_SETTLE_BOUND_MS, ids: abandoned.join("、") },
      ),
    );
    return abandoned;
  }

  private async settleOne(id: string): Promise<void> {
    const live = this.live.get(id);
    if (live === undefined) return;
    const session = await this.liveIfAssembled(id, live);
    if (session === undefined) {
      if (this.live.get(id) === live) this.forget(id);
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
      if (took < SLOW_STEP_MS) return;
      this.app.log.info(
        this.app.translator.t("唤醒会话「{id}」的步骤「{step}」耗时 {ms} ms", {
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
    const resolved = resolveModel(this.app, {
      session_model_id: row.model_id,

      session_reasoning_level: row.reasoning_level,
      agent_id: row.agent_id,

      provider_session_id: id,

      settings: this.app.settings.scoped({ workspace_id: row.workspace_id }),
    });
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
          "无法确定会话「{id}」的工作区目录：它的行记录没有指向任何工作区，工具在当前目录「{cwd}」下运行",
          { id, cwd: process.cwd() },
        ),
      );
    } else {
      cwd = resolve(workspaceRow.cwd);
    }

    const frozen = await this.sessionToolsOf(id, assembly.tools);
    const session = new Session(
      {
        sessions: this,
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
          this.app.translator.t("会话「{id}」的答复无法投递：{why}", {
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

    await this.noteRuntime(id);
    step("attach+start");
    return session;
  }

  private async reportAnswer(session: Session): Promise<void> {
    const owner = (await this.row(session.id))?.lineage;
    if (owner === undefined || owner === null) return;

    if (this.isAttended(session.id) && this.app.settings.attend_silences_reply) return;

    const answer = lastAssistantAnswer(session.agent.messages);
    if (answer === null) return;

    if (this.reported.has(answer.id)) return;
    this.reported.add(answer.id);

    try {
      const sent = await this.post({ from: session.id, to: owner, content: answer.text });
      if (sent.ok) return;

      this.app.log.warn(
        this.app.translator.t("会话「{id}」的答复没有送达它的发起者「{owner}」：{why}", {
          id: session.id,
          owner,
          why: rejectWhyOf(sent.reason, this.app.translator.t),
        }),
      );
    } catch (cause) {
      this.app.log.warn(
        this.app.translator.t("会话「{id}」的答复无法投递：{why}", {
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

  private assemblyRequest(row: SessionRow, model: Model): AssemblyRequest {
    const definition = this.app.agents.get(row.agent_id);
    return {
      model: model.declaration,
      permissions: definition?.permissions ?? DENY_ALL,
      shape: row.lineage === null ? "human" : "child",
    };
  }

  async diagnostics(id: string): Promise<readonly Rejection[]> {
    const row = await this.row(id);
    if (row === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法读取会话「{session_id}」的能力报告：存储中没有该记录", {
          session_id: id,
        }),
        {
          entity: "session",
          session_id: id,
        },
      );
    }
    await this.app.settings.forWorkspace(row.workspace_id);
    const model = resolveModel(this.app, {
      session_model_id: row.model_id,
      agent_id: row.agent_id,
      provider_session_id: id,
      settings: this.app.settings.scoped({ workspace_id: row.workspace_id }),
    }).model;
    const workspace = await this.app.workspaces.open(row.workspace_id);
    return (await workspace.assembly(this.assemblyRequest(row, model))).report;
  }

  async contextOf(id: string): Promise<SessionContext> {
    const row = await this.mustRow(id);
    const workspaceRow = await this.app.workspaces.row(row.workspace_id);
    await this.app.settings.forWorkspace(row.workspace_id);
    const model = resolveModel(this.app, {
      session_model_id: row.model_id,
      session_reasoning_level: row.reasoning_level,
      agent_id: row.agent_id,
      provider_session_id: id,
      settings: this.app.settings.scoped({ workspace_id: row.workspace_id }),
    }).model;
    const workspace = await this.app.workspaces.open(row.workspace_id);
    const assembly = await workspace.assembly(this.assemblyRequest(row, model));
    return {
      session_id: id,
      workspace_id: row.workspace_id,
      cwd: workspaceRow?.cwd ?? "",
      agent_id: row.agent_id,
      model_id: row.model_id,
      reasoning_level: row.reasoning_level,
      memory_file: this.app.paths.memoryFile,
      tools: [...assembly.allowed.allow.tools],
      skills: [...assembly.allowed.allow.skills],
      mcps: [...assembly.allowed.allow.mcps],
    };
  }

  async rewind(id: string, message_id: string): Promise<Rewound> {
    const live = this.live.get(id);

    const session =
      (await this.row(id)) === undefined || live === undefined
        ? undefined
        : await this.liveIfAssembled(
            id,
            live,
            this.app.translator.t("它的历史无法回退（没有持有历史的 agent）"),
          );
    if (session === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t(
          "无法撤回会话「{session_id}」的消息：该会话未在运行，请先唤醒该会话",
          {
            session_id: id,
          },
        ),
        { entity: "session", session_id: id },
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

    const doomed = assetIdsIn(agent.messages.slice(at));

    const removed = agent.rewind(message_id).length;

    await this.releaseAssets(doomed);
    return { content, removed };
  }

  async cost(id: string): Promise<SessionCost> {
    const row = await this.row(id);
    if (row === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法计算删除会话「{session_id}」的影响：存储中没有该记录", {
          session_id: id,
        }),
        {
          entity: "session",
          session_id: id,
        },
      );
    }
    const rows = await this.app.store.sessionMessages.listBySession(id);

    const live = this.live.get(id);
    const session = live === undefined ? undefined : await this.liveIfAssembled(id, live);

    const assets = this.referencedAssets(rows, session);
    return { message_count: rows.length, asset_count: assets.size };
  }

  private referencedAssets(rows: readonly MessageRow[], session: Session | undefined): Set<string> {
    const ids = assetIdsIn(rows);
    if (session === undefined) return ids;
    for (const message of session.agent.messages) {
      for (const block of blocksOf(message.content)) {
        if (block.type === "asset") ids.add(block.asset_id);
      }
    }
    return ids;
  }

  async delete(id: string): Promise<DeletedSession> {
    let finishDelete!: () => void;
    const deletion = new Promise<void>((resolve) => {
      finishDelete = resolve;
    });
    this.deleting.set(id, deletion);
    try {
      return await this.deleteNow(id);
    } finally {
      finishDelete();
      if (this.deleting.get(id) === deletion) this.deleting.delete(id);
    }
  }

  private async deleteNow(id: string): Promise<DeletedSession> {
    const rows = await this.app.store.sessionMessages.listBySession(id);
    const inbox = (await this.app.store.sessionInbox.listBySession(id)).length;

    this.cancelHandoff(id);

    // 表单与素材都是插件：`without` 掉就没有，不拦着会话删除。
    if (this.app.hasService("forms")) this.app.forms.forget(id);

    const live = this.live.get(id);
    const session =
      live === undefined
        ? undefined
        : await this.liveIfAssembled(
            id,
            live,
            this.app.translator.t(
              "它的活动 agent 无法在行记录消失之前停掉（行记录与两份账本本来就要删除）",
            ),
          );
    const referenced = this.referencedAssets(rows, session);
    if (session !== undefined) await session.killAndWait();
    await this.app.store.sessionInbox.clear(id);
    await this.app.store.sessionMessages.deleteBySession(id);

    await this.app.store.sessionTools.delete(id);

    await this.app.store.notices.clearBySession(id);

    const sessions = (await this.row(id)) === undefined ? 0 : 1;

    await this.app.store.sessions.delete(id);
    this.clearAttendance(id);

    if (sessions === 1) {
      this.announce(id, null);

      emitFact(this.app.events, { name: "session.removed", session_id: id });
    }

    const assets = await this.releaseAssets(referenced);
    return {
      message_count: rows.length,
      asset_count: assets,
      inbox_count: inbox,
      session_count: sessions,
    };
  }

  private async releaseAssets(candidates: ReadonlySet<string>): Promise<number> {
    if (candidates.size === 0) return 0;
    const stillUsed = new Set<string>();
    for (const session of await this.app.store.sessions.list()) {
      const live = this.live.get(session.id);
      const settled = live === undefined ? undefined : await this.liveIfAssembled(session.id, live);
      const referenced = this.referencedAssets(
        await this.app.store.sessionMessages.listBySession(session.id),
        settled,
      );
      for (const asset_id of referenced) stillUsed.add(asset_id);
    }
    let released = 0;
    for (const asset_id of candidates) {
      if (stillUsed.has(asset_id)) continue;
      if (this.app.hasService("assets")) await this.app.assets.forget(asset_id);
      released += 1;
    }

    return released;
  }

  running(id: string): Promise<Session> {
    const live = this.live.get(id);
    if (live === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法识别会话「{session_id}」：该会话未在运行，请先唤醒该会话", {
          session_id: id,
        }),
        { entity: "session", session_id: id },
      );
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
    if ((await this.row(id)) === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法读取会话「{session_id}」的排队区：存储中没有该记录", {
          session_id: id,
        }),
        {
          entity: "session",
          session_id: id,
        },
      );
    }
    return inboxEntriesOf(await this.app.store.sessionInbox.listBySession(id));
  }

  async clearInbox(id: string): Promise<number> {
    if ((await this.row(id)) === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法清空会话「{session_id}」的排队区：存储中没有该记录", {
          session_id: id,
        }),
        {
          entity: "session",
          session_id: id,
        },
      );
    }
    const live = this.live.get(id);
    const session =
      live === undefined
        ? undefined
        : await this.liveIfAssembled(
            id,
            live,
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
    const resolved = await resolveSession(this, id);
    if (resolved === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法打开会话「{session_id}」：存储中没有该记录", { session_id: id }),
        {
          entity: "session",
          session_id: id,
        },
      );
    }
    return {
      session: sessionViewOf(
        this.app.rows.claims("session"),
        resolved.row,
        resolved.session,
        this.isAttended(id),
      ),
      messages: await this.messagesOf(id, resolved.session),
      inbox: inboxEntriesOf(await this.app.store.sessionInbox.listBySession(id)),
    };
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
    const resolved = await resolveSession(this, id);
    if (resolved === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法识别会话「{session_id}」：存储中没有该记录", { session_id: id }),
        {
          entity: "session",
          session_id: id,
        },
      );
    }
    return sessionViewOf(
      this.app.rows.claims("session"),
      resolved.row,
      resolved.session,
      this.isAttended(id),
    );
  }

  async listViews(workspace_id?: string): Promise<SessionView[]> {
    const views: SessionView[] = [];
    for (const row of await this.list(workspace_id)) views.push(await this.viewOf(row.id));
    return views;
  }

  async historyOf(id: string, after?: string): Promise<AgentNS.Message[]> {
    const resolved = await resolveSession(this, id);
    if (resolved === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法读取会话「{session_id}」的历史：存储中没有该记录", {
          session_id: id,
        }),
        {
          entity: "session",
          session_id: id,
        },
      );
    }
    return await this.messagesOf(id, resolved.session, after);
  }

  private async messagesOf(
    id: string,
    session: Session | undefined,
    after?: string,
  ): Promise<AgentNS.Message[]> {
    if (session === undefined) {
      const options = after === undefined ? undefined : { after };
      return (await this.app.store.sessionMessages.listBySession(id, options)).map(wireMessageOf);
    }
    const messages = session.agent.messages;
    if (after === undefined) return [...messages];
    const at = messages.findIndex((message) => message.id === after);

    return at < 0 ? [...messages] : messages.slice(at + 1);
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
    const live = this.live.get(id);
    const session =
      live === undefined
        ? undefined
        : await this.liveIfAssembled(id, live, this.app.translator.t("它没有 agent 可以停掉"));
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

      const trip = this.restarting.get(id);
      if (trip !== undefined) await trip.catch(() => undefined);
      const deletion = this.deleting.get(id);
      if (deletion !== undefined) await deletion;
      const live = this.live.get(id);
      const settled = live === undefined ? undefined : await this.liveIfAssembled(id, live);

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
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法修改会话「{session_id}」：存储中没有该记录", { session_id: id }),
        {
          entity: "session",
          session_id: id,
        },
      );
    }
    return row;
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

const SESSION_SETTLE_BOUND_MS = 1_500;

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

function unresolvedModel(cause: unknown): "model-unresolved" | undefined {
  if (!(cause instanceof HostError)) return undefined;
  return cause.code === "model-missing" || cause.code === "agent-missing"
    ? "model-unresolved"
    : undefined;
}

function refusalOf(cause: unknown): PeerSessionSendRejectReason | undefined {
  if (!(cause instanceof HostError) && !(cause instanceof AgentError)) return undefined;
  if (cause.code === "input-paused") return "paused";
  if (cause.code === "closed") return "dead";
  return undefined;
}

function rejectWhyOf(reason: PeerSessionSendRejectReason, t: Translator): string {
  if (reason === "gone") return t("该会话已不存在");
  if (reason === "paused") return t("该会话已暂停受理新消息");
  return t("该会话此时收不了消息");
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
