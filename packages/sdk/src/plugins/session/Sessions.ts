import { resolve } from "node:path";

import { Agent, AgentError, AgentNS, Message } from "@ai-zen/agents-core";
import type { Model, Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { RowCells, RowCreationFacts } from "../../app/Rows.js";
import type { Translator } from "../../app/translator/index.js";
import { assetTransportHooks } from "../asset/transport.js";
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
  type ModelRequest,
  type ResolvedModel,
} from "../models/resolveModel.js";
import { describe, textOf } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import { assemble, type AssemblyRequest, type Rejection } from "../workspace/Assembly.js";
import type { MessageRow } from "../../store/Store.js";
import { lastAssistantAnswer, lastAssistantExcerpt } from "./excerpt.js";
import { memoryMessage } from "./memory.js";
import { promptMessages } from "./prompt.js";
import type {
  PeerSessionCreated,
  PeerSessionPosted,
  PeerSessionSendRejectReason,
  PeerSessionStatus,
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
import { autoTitle, retitle, type TitleDeps, type TitleOutcome } from "./title.js";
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
  | "has"
  | "hasService"
>;

export interface HandoffTicket {
  readonly signal: AbortSignal;

  readonly cancelled: boolean;
}

interface HandoffEntry {
  readonly controller: AbortController;
  cancelled: boolean;
}

export interface SessionGates {
  readonly inputPaused: boolean;
  readonly outputPaused: boolean;
}

export interface WakeOptions {
  readonly gates?: SessionGates;
  readonly queue?: "ledger" | "caller";
  readonly toolChange?: ToolChangeMode;
}

export interface RowChange {
  readonly sessionId: string;
  readonly row: SessionRow | null;
}

export interface SessionPatch {
  readonly name?: string;
  readonly nameSource?: SessionNameSource;
  readonly pinned?: boolean;
  readonly modelId?: string;
  readonly thinkingLevel?: string | null;
  readonly handoffFrom?: string | null;
  readonly archivedAt?: number | null;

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
  readonly agentId: string;
  readonly content: AgentNS.MessageContent;
  readonly messageId?: string;
  readonly signal?: AbortSignal;
}

export interface Rewound {
  readonly content: AgentNS.MessageContent;
  readonly removed: number;
}

export interface SessionCost {
  readonly messages: number;

  readonly assets: number;
}

export interface DeletedSession {
  readonly messages: number;

  readonly assets: number;
  readonly inbox: number;
  readonly sessions: number;
}

export interface OpenedSession {
  readonly session: SessionView;
  readonly messages: AgentNS.Message[];
  readonly inbox: WireInboxEntry[];
}

export interface SessionGatesWrite {
  readonly inputPaused?: boolean;
  readonly outputPaused?: boolean;
}

const IDEMPOTENCY_KEY_MAX = 255;

function wireMessageOf(row: MessageRow): AgentNS.Message {
  const { key, ...message } = row;
  return message;
}

function assetIdsIn(messages: readonly { content?: AgentNS.MessageContent }[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const block of blocksOf(message.content)) {
      if (block.type === "image") ids.add(block.assetId);
    }
  }
  return ids;
}

export class Sessions {
  private readonly live = new Map<string, Promise<Session>>();

  private readonly restarting = new Map<string, Promise<Session | undefined>>();

  private readonly reported = new Set<string>();

  private readonly handing = new Map<string, HandoffEntry>();

  private readonly swapping = new Set<string>();

  private readonly rowWatchers = new Map<string, Set<(row: SessionRow) => void>>();

  private readonly rowObservers = new Set<(change: RowChange) => void>();

  constructor(private readonly app: SessionsDeps) {}

  get t(): Translator {
    return this.app.translator.t;
  }

  isHandingOff(id: string): boolean {
    return this.handing.has(id);
  }

  suppressesPersist(id: string): boolean {
    return this.swapping.has(id);
  }

  beginHandoff(id: string, options?: { readonly suppressPersist?: boolean }): HandoffTicket {
    if (this.handing.has(id)) {
      throw new HostError(
        "handoff-in-progress",
        this.app.translator.t("会话「{sessionId}」正在交接：请在本次交接完成后重试", {
          sessionId: id,
        }),
        {
          entity: "session",
          sessionId: id,
          reason: "handoff-in-progress",
        },
      );
    }
    const entry: HandoffEntry = { controller: new AbortController(), cancelled: false };
    this.handing.set(id, entry);
    if (options?.suppressPersist === true) this.swapping.add(id);

    this.noteRuntime(id);
    return {
      signal: entry.controller.signal,
      get cancelled(): boolean {
        return entry.cancelled;
      },
    };
  }

  endHandoff(id: string): void {
    this.handing.delete(id);
    this.swapping.delete(id);
    this.noteRuntime(id);
  }

  cancelHandoff(id: string): boolean {
    const entry = this.handing.get(id);
    if (entry === undefined) return false;
    entry.cancelled = true;

    this.handing.delete(id);
    this.swapping.delete(id);

    this.noteRuntime(id);
    entry.controller.abort();
    return true;
  }

  row(id: string): SessionRow | undefined {
    return this.app.store.sessions.get(id);
  }

  list(workspaceId?: string): SessionRow[] {
    return workspaceId === undefined
      ? this.app.store.sessions.list()
      : this.app.store.sessions.listByWorkspace(workspaceId);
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

    this.noteRuntime(id);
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

  private announce(sessionId: string, row: SessionRow | null): void {
    if (row !== null) {
      for (const listener of this.rowWatchers.get(sessionId) ?? []) {
        try {
          listener(row);
        } catch (cause) {
          this.app.log.warn(
            this.app.translator.t("无法向会话「{sessionId}」的一个行监听器报出行记录：{why}", {
              sessionId,
              why: cause instanceof Error ? cause.message : String(cause),
            }),
          );
        }
      }
    }
    this.announceToWatchers(sessionId, row, "行记录");
  }

  noteRuntime(id: string): void {
    const row = this.row(id);
    if (row === undefined) return;
    this.announceToWatchers(id, row, "运行状态");
  }

  register(row: SessionRow): SessionRow {
    this.app.store.sessions.put(row);
    this.announce(row.id, row);
    return row;
  }

  private announceToWatchers(sessionId: string, row: SessionRow | null, what: string): void {
    for (const listener of this.rowObservers) {
      try {
        listener({ sessionId, row });
      } catch (cause) {
        this.app.log.warn(
          this.app.translator.t("无法向整张表的观察者报出会话「{sessionId}」的{what}：{why}", {
            sessionId,
            what: this.app.translator.t(what),
            why: cause instanceof Error ? cause.message : String(cause),
          }),
        );
      }
    }
  }

  patch(id: string, changes: SessionPatch): SessionRow {
    const row = this.mustRow(id);
    const next: SessionRow = {
      ...row,
      name: changes.name ?? row.name,
      nameSource: changes.nameSource ?? row.nameSource,
      pinned: changes.pinned ?? row.pinned,
      modelId: changes.modelId ?? row.modelId,

      thinkingLevel:
        changes.thinkingLevel === undefined ? row.thinkingLevel : changes.thinkingLevel,
      handoffFrom: changes.handoffFrom === undefined ? row.handoffFrom : changes.handoffFrom,
      archivedAt: changes.archivedAt === undefined ? row.archivedAt : changes.archivedAt,

      ext:
        changes.ext === undefined
          ? row.ext
          : extBagWith(this.app.rows.claims("session"), row, changes.ext.key, changes.ext.changes),
      updatedAt: this.app.clock.now(),
    };
    this.app.store.sessions.put(next);

    const changed = changedCellsOf(row, next);
    if (changed.length > 0) {
      this.announce(next.id, next);
      emitFact(this.app.events, {
        name: "session.changed",
        sessionId: next.id,
        changed: [...changed],
      });
    }
    return next;
  }

  touch(id: string): void {
    if (this.row(id) === undefined) return;
    this.patch(id, {});
  }

  async setModel(
    id: string,
    input: { modelId?: string; thinkingLevel?: string | null },
  ): Promise<SessionRow> {
    if (input.modelId === undefined && input.thinkingLevel === undefined) {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法更换会话「{sessionId}」的模型：modelId 与 thinkingLevel 均未提供",
          {
            sessionId: id,
          },
        ),
        { entity: "session", sessionId: id },
      );
    }

    const row = this.mustRow(id);
    const resolved =
      input.modelId === undefined
        ? undefined
        : resolveModel(this.app, {
            sessionModelId: input.modelId,
            agentId: row.agentId,

            providerSessionId: id,
          });

    const thinkingLevel =
      input.thinkingLevel === undefined
        ? resolved === undefined
          ? row.thinkingLevel
          : null
        : this.checkedLevel(id, resolved?.modelId ?? row.modelId, input.thinkingLevel);
    const next = this.patch(id, {
      ...(resolved === undefined ? {} : { modelId: resolved.modelId }),
      thinkingLevel,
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
        effectiveThinkingLevel(this.app, row.agentId, next.thinkingLevel),
        next.modelId === null ? undefined : this.app.models.model(next.modelId)?.model,
        this.app.log,
        this.app.translator.t,
      );
    }
    return next;
  }

  private checkedLevel(
    sessionId: string,
    modelId: string | null,
    level: string | null,
  ): string | null {
    if (level === null) return null;

    const { declared, selectable } = selectableLevelsOf(this.app, modelId);
    if (declared.length === 0) {
      throw new HostError(
        "thinking-level-unavailable",
        this.app.translator.t(
          "无法为会话「{sessionId}」设置 thinkingLevel「{level}」：模型「{modelId}」未声明任何思考档位",
          { sessionId, level, modelId: modelId ?? "" },
        ),
        {
          entity: "session",
          sessionId,
          field: "thinkingLevel",
          value: level,
          modelId,
          levels: declared,
        },
      );
    }
    if (!selectable.includes(level)) {
      if (declared.includes(level)) {
        throw new HostError(
          "thinking-level-invalid",
          this.app.translator.t(
            "无法为会话「{sessionId}」设置 thinkingLevel「{level}」：模型「{modelId}」声明了该档位，但内核不支持，请求无法携带。请更正模型 reasoningLevels 中的名称",
            { sessionId, level, modelId: modelId ?? "" },
          ),
          {
            entity: "session",
            sessionId,
            field: "thinkingLevel",
            value: level,
            modelId,
            levels: selectable,
            declared,
          },
        );
      }
      throw new HostError(
        "thinking-level-invalid",
        this.app.translator.t(
          "无法为会话「{sessionId}」设置 thinkingLevel「{level}」：模型「{modelId}」未声明该档位，已声明的档位为 {levels}",
          { sessionId, level, modelId: modelId ?? "", levels: declared.join("、") },
        ),
        {
          entity: "session",
          sessionId,
          field: "thinkingLevel",
          value: level,
          modelId,
          levels: declared,
        },
      );
    }
    return level;
  }

  titleInBackground(id: string): void {
    void autoTitle(this.titleTarget, id);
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

  create(input: {
    workspaceId: string;
    agentId?: string;
    modelId?: string;
    lineage?: string | null;
    systemPrompt?: string;
  }): SessionRow {
    const agent = this.agentOf(input.agentId, input.workspaceId);
    const scope = this.app.settings.scoped({ workspaceId: input.workspaceId });
    const resolved = this.pickModel({
      sessionModelId: input.modelId ?? null,

      agentId: agent.placeholder ? null : agent.agentId,

      sessionThinkingLevel: null,

      settings: scope,
    });

    const systemPrompt = textOf(input.systemPrompt);

    if (systemPrompt !== undefined) this.assertSystemPromptFits(resolved.model, resolved.modelId);
    const at = this.app.clock.now();
    const row: SessionRow = {
      id: this.app.ids.next(),
      workspaceId: input.workspaceId,
      name: new Date(at).toISOString(),
      nameSource: "default",
      pinned: false,

      agentId: agent.agentId,
      modelId: resolved.modelId,
      thinkingLevel: null,
      lineage: input.lineage ?? null,
      createdAt: at,
      updatedAt: at,

      ext: seededExt(this.app.rows.claims("session"), { lineage: input.lineage ?? null }, {}),
    };

    const created = this.register(row);

    for (const message of promptMessages(
      this.app.agents.promptOf(agent.agentId),
      this.app.log,
      this.app.translator.t,
    )) {
      this.app.store.sessionMessages.upsert(created.id, message);
    }

    if (created.lineage === null) {
      this.app.store.sessionMessages.upsert(
        created.id,
        memoryMessage(this.app.paths.memoryFile, this.app.log, this.app.translator.t),
      );
    }

    if (systemPrompt !== undefined) {
      this.app.store.sessionMessages.upsert(created.id, clientSystemPromptMessage(systemPrompt));
    }

    emitFact(this.app.events, {
      name: "session.created",
      sessionId: created.id,
      workspaceId: created.workspaceId,
    });
    return created;
  }

  private assertSystemPromptFits(model: Model, modelId: string): void {
    if (!hoistsSystemMessages(model)) return;
    throw new HostError(
      "input-invalid",
      this.app.translator.t(
        "本会话不支持 systemPrompt：模型「{modelId}」将 system 消息提升到请求体顶层，历史中段的 system 消息无法保持原有位置",
        { modelId },
      ),
      { entity: "model", modelId, field: "systemPrompt" },
    );
  }

  ensureSystemPrompt(session: Session, systemPrompt: string | undefined): void {
    const text = textOf(systemPrompt);
    if (text === undefined) return;
    const present = session.agent.messages.some(
      (message) => message.role === AgentNS.Role.System && message.content === text,
    );
    if (present) return;
    this.assertSystemPromptFits(session.agent.model, session.agent.model.id);
    const message = clientSystemPromptMessage(text);
    this.app.store.sessionMessages.upsert(session.id, message);
    session.agent.messages.push(message);
  }

  private agentOf(
    named: string | undefined,
    workspaceId: string,
  ): { agentId: string; placeholder: boolean } {
    const asked = textOf(named);
    if (asked !== undefined) return { agentId: asked, placeholder: false };

    const configured = this.app.settings.scoped({ workspaceId }).defaultAgent;
    if (configured !== null && this.app.agents.get(configured) !== undefined) {
      return { agentId: configured, placeholder: false };
    }

    const placeholder = this.app.ids.next();
    this.app.log.warn(
      configured === null
        ? this.app.translator.t(
            '创建会话时没有助手：配置中没有「defaultAgent」，因此该会话的行记录带着占位 id「{placeholder}」，唤醒后提示词为空、也没有任何权限。可以用 settings.set { key: "defaultAgent", value } 设置一个，之后创建的会话就会使用它',
            { placeholder },
          )
        : this.app.translator.t(
            "创建会话时没有助手：配置中的「defaultAgent」是「{configured}」，但没有任何助手定义的 id 是它，因此该会话的行记录带着占位 id「{placeholder}」，唤醒后提示词为空、也没有任何权限",
            { configured, placeholder },
          ),
    );
    return { agentId: placeholder, placeholder: true };
  }

  async openPeerSession(input: {
    from: string;
    prompt: string;
    agentId?: string;
    modelId?: string;
    label?: string;
    cwd?: string;
  }): Promise<PeerSessionCreated> {
    const opener = this.row(input.from);

    if (opener === undefined) return { ok: false, reason: "no-caller" };
    if (input.agentId !== undefined && this.app.agents.get(input.agentId) === undefined) {
      return { ok: false, reason: "agent_missing" };
    }

    const workspaceId =
      input.cwd === undefined
        ? opener.workspaceId
        : this.peerWorkspaceOf(opener.workspaceId, input.cwd);
    if (workspaceId === undefined) return { ok: false, reason: "workspace_missing" };

    const agentId =
      input.agentId ??
      (this.app.agents.get(opener.agentId) === undefined ? undefined : opener.agentId);

    let row: SessionRow;

    await this.app.settings.forWorkspace(workspaceId);
    try {
      row = this.create({
        workspaceId,
        ...(agentId === undefined ? {} : { agentId }),
        lineage: input.from,
        ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
      });
    } catch (cause) {
      const rejected = unresolvedModel(cause);
      if (rejected === undefined) throw cause;
      return { ok: false, reason: rejected };
    }

    const named =
      input.label === undefined
        ? row
        : this.patch(row.id, { name: input.label, nameSource: "user" });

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

    return { ok: true, sessionId: row.id, label: named.name };
  }

  private peerWorkspaceOf(openerWorkspaceId: string, cwd: string): string | undefined {
    const base = this.app.workspaces.row(openerWorkspaceId)?.cwd;
    try {
      const row = this.app.workspaces.ensure(
        base === undefined ? resolve(cwd) : resolve(base, cwd),
      );
      return row.id;
    } catch (cause) {
      if (cause instanceof HostError && cause.code === "cwd-not-directory") return undefined;
      throw cause;
    }
  }

  async post(input: { from: string; to: string; content: string }): Promise<PeerSessionPosted> {
    if (this.row(input.to) === undefined) return { ok: false, reason: "gone" };
    const live = this.live.get(input.to);
    if (live === undefined) return { ok: false, reason: "dead" };

    const session = await this.liveIfAssembled(input.to, live);
    if (session === undefined) return { ok: false, reason: "dead" };

    const label = this.row(input.from)?.name ?? input.from;
    try {
      session.push({
        content: input.content,
        priority: "high",
        source: { kind: "agent", label },
      });
    } catch (cause) {
      const refused = refusalOf(cause);
      if (refused === undefined) throw cause;
      return { ok: false, reason: refused };
    }

    return { ok: true, owned: this.row(input.to)?.lineage === input.from };
  }

  async statusOf(id: string): Promise<PeerSessionStatus> {
    const row = this.row(id);
    if (row === undefined) return { found: false, status: null };

    const live = this.live.get(id);
    if (live === undefined) return this.storedStatus(row);

    const session = await this.liveIfAssembled(id, live);
    if (session === undefined) return this.storedStatus(row);

    return {
      found: true,

      status: session.agent.state,
      alive: true,
      label: row.name,
      lastMessage: lastAssistantExcerpt(session.agent.messages),
    };
  }

  private storedStatus(row: SessionRow): PeerSessionStatus {
    return {
      found: true,
      status: null,
      alive: false,
      label: row.name,
      lastMessage: lastAssistantExcerpt(this.app.store.sessionMessages.listBySession(row.id)),
    };
  }

  async wakeForPeer(input: {
    from: string;
    sessionId: string;
    message?: string;
  }): Promise<PeerSessionWoken> {
    const row = this.row(input.sessionId);
    if (row === undefined) return { found: false };
    try {
      await this.wake(input.sessionId);
    } catch (cause) {
      const rejected = unresolvedModel(cause);
      if (rejected === undefined) throw cause;
      return { found: true, label: row.name, delivered: false, reason: rejected };
    }

    const label = this.row(input.sessionId)?.name ?? input.sessionId;
    const delivered =
      input.message === undefined
        ? false
        : (await this.post({ from: input.from, to: input.sessionId, content: input.message })).ok;
    return { found: true, label, delivered };
  }

  wake(id: string, options?: WakeOptions): Promise<Session> {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法识别会话「{sessionId}」：存储中没有该记录，无法唤醒", {
          sessionId: id,
        }),
        {
          entity: "session",
          sessionId: id,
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
    options?: { readonly toolChange?: ToolChangeMode },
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
    options?: { readonly toolChange?: ToolChangeMode },
  ): Promise<Session | undefined> {
    const live = this.live.get(id);
    if (live === undefined) return undefined;

    const session = await this.liveIfAssembled(
      id,
      live,
      this.app.translator.t("无法按新定义重建它的 agent"),
    );
    if (session === undefined) return undefined;

    const queued = this.app.store.sessionInbox.listBySession(id);

    const outputPaused = session.agent.isInboxOutputPaused;
    const inputPaused = session.agent.isInboxInputPaused;

    const closing = session.killAndWait();

    for (const entry of queued) this.app.store.sessionInbox.insert(id, entry);
    await closing;

    const next = await this.wake(id, {
      gates: { outputPaused, inputPaused },
      queue: "caller",
      ...(options?.toolChange === undefined ? {} : { toolChange: options.toolChange }),
    });

    next.restoreQueued(queued);
    return next;
  }

  async applyInterruptStrategies(): Promise<number> {
    let applied = 0;
    for (const [id, live] of this.live) {
      const session = await this.liveIfAssembled(id, live);
      if (session === undefined) continue;

      const row = this.row(id);
      if (row === undefined) continue;
      const settings = await this.app.settings.forWorkspace(row.workspaceId);
      session.agent.abortedStrategy = settings.abortedStrategy;
      applied += 1;
    }
    return applied;
  }

  async refreshModels(workspaceId?: string): Promise<number> {
    let refreshed = 0;
    for (const [id, live] of this.live) {
      const row = this.row(id);

      if (row === undefined) continue;
      if (workspaceId !== undefined && row.workspaceId !== workspaceId) continue;
      const session = await this.liveIfAssembled(
        id,
        live,
        this.app.translator.t("它所用的模型无法刷新（没有可以挂上模型的 agent）"),
      );
      if (session === undefined) continue;
      let resolved: ResolvedModel;
      try {
        resolved = this.pickModel({
          sessionModelId: row.modelId,

          sessionThinkingLevel: row.thinkingLevel,
          agentId: row.agentId,
          providerSessionId: id,
          settings: this.app.settings.scoped({ workspaceId: row.workspaceId }),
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

      if (resolved.modelId !== row.modelId) continue;
      session.agent.model = resolved.model;
      session.agent.params = resolved.params;
      refreshed += 1;
    }
    return refreshed;
  }

  async reassemble(
    workspaceId?: string,
    options?: { readonly toolChange?: ToolChangeMode },
  ): Promise<number> {
    let seated = 0;
    for (const [id, live] of this.live) {
      const row = this.row(id);

      if (row === undefined) continue;
      if (workspaceId !== undefined && row.workspaceId !== workspaceId) continue;
      const session = await this.liveIfAssembled(id, live);
      if (session === undefined) continue;
      const workspace = await this.app.workspaces.open(row.workspaceId);

      await this.app.settings.forWorkspace(row.workspaceId);

      const assembly = workspace.assembly(this.assemblyRequest(row, session.agent.model));
      session.agent.tools.splice(0, session.agent.tools.length, ...assembly.tools);

      this.applyToolChange(session, options?.toolChange);
      seated += 1;
    }
    return seated;
  }

  async closeAll(): Promise<readonly string[]> {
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
    await this.app.agents.refresh(row.agentId);

    await this.app.settings.forWorkspace(row.workspaceId);
    const resolved = this.pickModel({
      sessionModelId: row.modelId,

      sessionThinkingLevel: row.thinkingLevel,
      agentId: row.agentId,

      providerSessionId: id,

      settings: this.app.settings.scoped({ workspaceId: row.workspaceId }),
    });
    const workspace = await this.app.workspaces.open(row.workspaceId);
    const assembly = workspace.assembly(this.assemblyRequest(row, resolved.model));

    const frozen = this.sessionToolsOf(id, assembly.tools);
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
      resolved.model,

      resolved.params,
      assembly.tools,
      frozen.sent,
    );

    session.agent.use(assetTransportHooks(this.app));

    session.agent.use(this.app.pipelines.hooks());

    if (options?.queue === "caller") await session.restoreHistory();
    else await session.restore();

    session.attach();

    this.applyToolChange(session, options?.toolChange);

    session.agent.on("idle", () => this.reportAnswer(session));

    const gates = options?.gates;
    if (gates !== undefined) {
      if (gates.outputPaused) session.agent.pauseInboxOutput();
      if (gates.inputPaused) session.agent.pauseInboxInput();
    }

    void session.agent.start();

    this.noteRuntime(id);
    return session;
  }

  private reportAnswer(session: Session): void {
    const owner = this.row(session.id)?.lineage;
    if (owner === undefined || owner === null) return;

    const answer = lastAssistantAnswer(session.agent.messages);
    if (answer === null) return;

    if (this.reported.has(answer.id)) return;
    this.reported.add(answer.id);

    void this.post({ from: session.id, to: owner, content: answer.text })
      .then((sent) => {
        if (sent.ok) return;

        this.app.log.warn(
          this.app.translator.t("会话「{id}」的答复没有送达它的发起者「{owner}」：{why}", {
            id: session.id,
            owner,
            why: rejectWhyOf(sent.reason, this.app.translator.t),
          }),
        );
      })

      .catch((cause: unknown) => {
        this.app.log.warn(
          this.app.translator.t("会话「{id}」的答复无法投递：{why}", {
            id: session.id,
            why: describe(cause),
          }),
        );
      });
  }

  private sessionToolsOf(sessionId: string, live: readonly Tool[]): SessionTools {
    const known = this.app.store.sessionTools.get(sessionId);
    if (known !== undefined) return known;
    const first: SessionTools = { sent: toolsRecordOf(live), told: toolsRecordOf(live) };
    this.app.store.sessionTools.put(sessionId, first);
    return first;
  }

  private applyToolChange(session: Session, mode: ToolChangeMode = "hint"): void {
    const live = toolsRecordOf(session.agent.tools);
    const record = this.sessionToolsOf(session.id, session.agent.tools);

    if (mode === "refresh") {
      const sentChanged = JSON.stringify(record.sent) !== JSON.stringify(live);
      if (sentChanged) {
        session.agent.sentTools.splice(0, session.agent.sentTools.length, ...live);
      }
      if (sentChanged || JSON.stringify(record.told) !== JSON.stringify(live)) {
        this.app.store.sessionTools.put(session.id, { sent: live, told: live });
      }
      return;
    }

    const diff = diffTools(record.told, live);
    if (diff === undefined) return;
    const message = toolsChangedMessage(diff);
    this.app.store.sessionMessages.upsert(session.id, message);
    session.agent.append(message);
    this.app.store.sessionTools.put(session.id, { sent: record.sent, told: live });
  }

  private assemblyRequest(row: SessionRow, model: Model): AssemblyRequest {
    const definition = this.app.agents.get(row.agentId);
    return {
      model: model.declaration,
      permissions: definition?.permissions ?? DENY_ALL,
      shape: row.lineage === null ? "human" : "child",
    };
  }

  async diagnostics(id: string): Promise<readonly Rejection[]> {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法读取会话「{sessionId}」的能力报告：存储中没有该记录", {
          sessionId: id,
        }),
        {
          entity: "session",
          sessionId: id,
        },
      );
    }
    const model = this.pickModel({
      sessionModelId: row.modelId,
      agentId: row.agentId,
      providerSessionId: id,
      settings: this.app.settings.scoped({ workspaceId: row.workspaceId }),
    }).model;
    const workspace = await this.app.workspaces.open(row.workspaceId);

    await this.app.settings.forWorkspace(row.workspaceId);
    return workspace.assembly(this.assemblyRequest(row, model)).report;
  }

  async rewind(id: string, messageId: string): Promise<Rewound> {
    const live = this.live.get(id);

    const session =
      this.row(id) === undefined || live === undefined
        ? undefined
        : await this.liveIfAssembled(
            id,
            live,
            this.app.translator.t("它的历史无法回退（没有持有历史的 agent）"),
          );
    if (session === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法撤回会话「{sessionId}」的消息：该会话未在运行，请先唤醒该会话", {
          sessionId: id,
        }),
        { entity: "session", sessionId: id },
      );
    }
    const agent = session.agent;

    const queued = agent.inboxSize;
    if (queued > 0) {
      throw new HostError(
        "session-busy",
        this.app.translator.t(
          "无法撤回会话「{sessionId}」的消息：还有 {count} 条消息在队列中等待处理，请等待其完成或清空队列",
          { sessionId: id, count: queued },
        ),
        { entity: "session", sessionId: id, reason: "pending" },
      );
    }
    if (agent.state === "working") {
      throw new HostError(
        "session-busy",
        this.app.translator.t("无法撤回会话「{sessionId}」的消息：当前轮次仍在运行，请等待其结束", {
          sessionId: id,
        }),
        {
          entity: "session",
          sessionId: id,
          reason: "working",
        },
      );
    }

    const at = agent.messages.findIndex((message) => message.id === messageId);
    const target = at < 0 ? undefined : agent.messages[at];
    if (target === undefined) {
      throw new HostError(
        "message-missing",
        this.app.translator.t(
          "无法撤回会话「{sessionId}」的消息：历史中没有 id 为「{messageId}」的消息",
          { sessionId: id, messageId },
        ),
        { entity: "message", sessionId: id, messageId },
      );
    }
    if (target.role !== "user") {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法撤回会话「{sessionId}」的消息：消息「{messageId}」是 {role} 消息，撤回点只能是用户消息",
          { sessionId: id, messageId, role: target.role },
        ),
        { entity: "message", sessionId: id, messageId, field: "messageId" },
      );
    }

    const content = target.content ?? "";

    const doomed = assetIdsIn(agent.messages.slice(at));

    const removed = agent.rewind(messageId).length;

    await this.releaseAssets(doomed);
    return { content, removed };
  }

  async cost(id: string): Promise<SessionCost> {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法计算删除会话「{sessionId}」的影响：存储中没有该记录", {
          sessionId: id,
        }),
        {
          entity: "session",
          sessionId: id,
        },
      );
    }
    const rows = this.app.store.sessionMessages.listBySession(id);

    const live = this.live.get(id);
    const session = live === undefined ? undefined : await this.liveIfAssembled(id, live);

    const assets = this.referencedAssets(rows, session);
    return { messages: rows.length, assets: assets.size };
  }

  private referencedAssets(rows: readonly MessageRow[], session: Session | undefined): Set<string> {
    const ids = assetIdsIn(rows);
    if (session === undefined) return ids;
    for (const message of session.agent.messages) {
      for (const block of blocksOf(message.content)) {
        if (block.type === "image") ids.add(block.assetId);
      }
    }
    return ids;
  }

  async delete(id: string): Promise<DeletedSession> {
    const rows = this.app.store.sessionMessages.listBySession(id);
    const inbox = this.app.store.sessionInbox.listBySession(id).length;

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
    if (session !== undefined) session.kill();
    this.app.store.sessionInbox.clear(id);
    this.app.store.sessionMessages.deleteBySession(id);

    this.app.store.sessionTools.delete(id);

    this.app.store.notices.clearBySession(id);

    const sessions = this.row(id) === undefined ? 0 : 1;

    this.app.store.sessions.delete(id);

    if (sessions === 1) {
      this.announce(id, null);

      emitFact(this.app.events, { name: "session.removed", sessionId: id });
    }

    const assets = await this.releaseAssets(referenced);
    return { messages: rows.length, assets, inbox, sessions };
  }

  private async releaseAssets(candidates: ReadonlySet<string>): Promise<number> {
    if (candidates.size === 0) return 0;
    const stillUsed = new Set<string>();
    for (const session of this.app.store.sessions.list()) {
      const live = this.live.get(session.id);
      const settled = live === undefined ? undefined : await this.liveIfAssembled(session.id, live);
      const referenced = this.referencedAssets(
        this.app.store.sessionMessages.listBySession(session.id),
        settled,
      );
      for (const assetId of referenced) stillUsed.add(assetId);
    }
    let released = 0;
    for (const assetId of candidates) {
      if (stillUsed.has(assetId)) continue;
      if (this.app.hasService("assets")) await this.app.assets.forget(assetId);
      released += 1;
    }

    return released;
  }

  running(id: string): Promise<Session> {
    const live = this.live.get(id);
    if (live === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法识别会话「{sessionId}」：该会话未在运行，请先唤醒该会话", {
          sessionId: id,
        }),
        { entity: "session", sessionId: id },
      );
    }
    return live;
  }

  wireRowOf(row: SessionRow): SessionWireRow {
    return sessionWireRowOf(this.app.rows.claims("session"), row);
  }

  setPinned(id: string, pinned?: boolean): SessionWireRow {
    const row = this.mustRow(id);
    return this.wireRowOf(this.patch(id, { pinned: pinned ?? !row.pinned }));
  }

  inboxOf(id: string): WireInboxEntry[] {
    if (this.row(id) === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法读取会话「{sessionId}」的排队区：存储中没有该记录", {
          sessionId: id,
        }),
        {
          entity: "session",
          sessionId: id,
        },
      );
    }
    return inboxEntriesOf(this.app.store.sessionInbox.listBySession(id));
  }

  async clearInbox(id: string): Promise<number> {
    if (this.row(id) === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法清空会话「{sessionId}」的排队区：存储中没有该记录", {
          sessionId: id,
        }),
        {
          entity: "session",
          sessionId: id,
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
    if (session === undefined) return this.app.store.sessionInbox.clear(id);
    return session.clearInbox();
  }

  async setGates(id: string, gates: SessionGatesWrite): Promise<SessionView> {
    if (gates.inputPaused === undefined && gates.outputPaused === undefined) {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法修改会话「{sessionId}」的开关：inputPaused 与 outputPaused 均未提供",
          {
            sessionId: id,
          },
        ),
        { entity: "session", sessionId: id },
      );
    }
    const session = await this.running(id);

    if (gates.inputPaused !== undefined) {
      if (gates.inputPaused) session.agent.pauseInboxInput();
      else session.agent.resumeInboxInput();
    }
    if (gates.outputPaused !== undefined) {
      if (gates.outputPaused) session.agent.pauseInboxOutput();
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
        this.app.translator.t("无法打开会话「{sessionId}」：存储中没有该记录", { sessionId: id }),
        {
          entity: "session",
          sessionId: id,
        },
      );
    }
    return {
      session: sessionViewOf(this.app.rows.claims("session"), resolved.row, resolved.session),
      messages: await this.historyOf(id),
      inbox: inboxEntriesOf(this.app.store.sessionInbox.listBySession(id)),
    };
  }

  async retitle(id: string): Promise<TitleOutcome> {
    return await retitle(this.titleTarget, id);
  }

  async runOnce(request: RunOnceRequest): Promise<{ messages: AgentNS.Message[] }> {
    const cwd = resolve(request.cwd);

    const read = readOrThrow(
      request.agentId,
      await this.app.agents.refresh(request.agentId),
      this.app.translator.t,
    );
    const definition = read.definition;

    const settings = await this.app.settings.forCwd(cwd);
    const resolved = resolveModel(this.app, { agentId: request.agentId, settings });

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

      abortedStrategy: settings.abortedStrategy,
    });

    const guardLine = definition.guardThreshold;
    if (guardLine !== undefined) {
      agent.use(hardLineOf(guardLine, this.app.translator.at({ cwd })));
    }
    agent.use(assetTransportHooks(this.app));

    const messages = await agent.runOnce(
      {
        content: request.content,

        priority: "high",
        source: { kind: "user" },
        ...(request.messageId === undefined ? {} : { messageId: request.messageId }),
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
        this.app.translator.t("无法识别会话「{sessionId}」：存储中没有该记录", { sessionId: id }),
        {
          entity: "session",
          sessionId: id,
        },
      );
    }
    return sessionViewOf(this.app.rows.claims("session"), resolved.row, resolved.session);
  }

  async listViews(workspaceId?: string): Promise<SessionView[]> {
    const views: SessionView[] = [];
    for (const row of this.list(workspaceId)) views.push(await this.viewOf(row.id));
    return views;
  }

  async historyOf(id: string, after?: string): Promise<AgentNS.Message[]> {
    const resolved = await resolveSession(this, id);
    if (resolved === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法读取会话「{sessionId}」的历史：存储中没有该记录", {
          sessionId: id,
        }),
        {
          entity: "session",
          sessionId: id,
        },
      );
    }
    return this.messagesOf(id, resolved.session, after);
  }

  private messagesOf(id: string, session: Session | undefined, after?: string): AgentNS.Message[] {
    if (session === undefined) {
      const options = after === undefined ? undefined : { after };
      return this.app.store.sessionMessages.listBySession(id, options).map(wireMessageOf);
    }
    const messages = session.agent.messages;
    if (after === undefined) return [...messages];
    const at = messages.findIndex((message) => message.id === after);

    return at < 0 ? [...messages] : messages.slice(at + 1);
  }

  async createIn(
    workspaceId: string,
    input: { readonly agentId?: string; readonly systemPrompt?: string } = {},
  ): Promise<SessionWireRow> {
    if (this.app.workspaces.row(workspaceId) === undefined) {
      throw new HostError(
        "workspace-missing",
        this.app.translator.t("无法在项目「{workspaceId}」中创建会话：存储中没有该记录", {
          workspaceId,
        }),
        { entity: "workspace", workspaceId },
      );
    }

    await this.app.settings.forWorkspace(workspaceId);
    return sessionWireRowOf(
      this.app.rows.claims("session"),
      this.create({
        workspaceId,
        ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
        ...(input.systemPrompt === undefined ? {} : { systemPrompt: input.systemPrompt }),
      }),
    );
  }

  rename(id: string, name: string): SessionWireRow {
    const trimmed = name.trim();
    if (trimmed === "") {
      throw new HostError(
        "input-invalid",
        this.app.translator.t("无法修改会话「{sessionId}」的名称：提供的名称为空", {
          sessionId: id,
        }),
        {
          entity: "session",
          sessionId: id,
          field: "name",
          value: name,
        },
      );
    }
    return sessionWireRowOf(
      this.app.rows.claims("session"),
      this.patch(id, { name: trimmed, nameSource: "user" }),
    );
  }

  async pushInto(
    id: string,
    input: {
      readonly content: AgentNS.MessageContent;
      readonly idempotencyKey?: string;
      readonly priority?: "high" | "low";
      readonly source?: string;
    },
  ): Promise<{ sessionId: string; messageId: string }> {
    const { idempotencyKey, source } = input;
    if (
      idempotencyKey !== undefined &&
      (idempotencyKey.length === 0 || idempotencyKey.length > IDEMPOTENCY_KEY_MAX)
    ) {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法向会话「{sessionId}」投递消息：idempotencyKey 长度为 {length} 个字符，仅接受 1 到 {max} 个字符",
          { sessionId: id, length: idempotencyKey.length, max: IDEMPOTENCY_KEY_MAX },
        ),
        { entity: "session", sessionId: id, field: "idempotencyKey" },
      );
    }

    if (source === "") {
      throw new HostError(
        "input-invalid",
        this.app.translator.t(
          "无法向会话「{sessionId}」投递消息：source 为空字符串；该字段可以不提供，或提供非空标签",
          { sessionId: id },
        ),
        { entity: "session", sessionId: id, field: "source" },
      );
    }
    const session = await this.running(id);
    const delivered = session.push({
      content: input.content,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...(input.priority === undefined ? {} : { priority: input.priority }),

      ...(source === undefined ? {} : { source: { kind: "system", label: source } }),
    });
    return { sessionId: session.id, messageId: delivered.messageId };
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
    session?.kill();
  }

  async resume(id: string, systemPrompt?: string): Promise<Session> {
    const session = await this.wake(id);
    this.ensureSystemPrompt(session, systemPrompt);
    return session;
  }

  async *watchAll(): AsyncIterable<SessionWatchFrame> {
    yield* sessionWatch({ sessions: this, rows: this.app.rows });
  }

  async *updatesOf(id: string): AsyncIterable<SessionUpdateFrame> {
    const claims = this.app.rows.claims("session");
    let session = await this.running(id);
    for (;;) {
      yield* sessionUpdates(session, id);

      const trip = this.restarting.get(id);
      if (trip !== undefined) await trip.catch(() => undefined);
      const live = this.live.get(id);
      const settled = live === undefined ? undefined : await this.liveIfAssembled(id, live);

      // 同一个 Session 不算后继
      const next = settled === session ? undefined : settled;
      const frame = sessionFrameOf(id, claims, this.row(id), next, this.app.log);
      if (frame !== undefined) yield frame;
      if (next === undefined) return;
      session = next;
    }
  }

  private mustRow(id: string): SessionRow {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "session-missing",
        this.app.translator.t("无法修改会话「{sessionId}」：存储中没有该记录", { sessionId: id }),
        {
          entity: "session",
          sessionId: id,
        },
      );
    }
    return row;
  }

  private pickModel(request: ModelRequest): ResolvedModel {
    return resolveModel(this.app, request);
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
  if (before.nameSource !== after.nameSource) changed.push("nameSource");
  if (before.pinned !== after.pinned) changed.push("pinned");
  if (before.modelId !== after.modelId) changed.push("modelId");
  if (before.thinkingLevel !== after.thinkingLevel) changed.push("thinkingLevel");
  if (before.workspaceId !== after.workspaceId) changed.push("workspaceId");
  if (before.agentId !== after.agentId) changed.push("agentId");
  if (before.lineage !== after.lineage) changed.push("lineage");
  if (before.handoffFrom !== after.handoffFrom) changed.push("handoffFrom");
  if (before.archivedAt !== after.archivedAt) changed.push("archivedAt");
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

function unresolvedModel(cause: unknown): "model_unresolved" | undefined {
  if (!(cause instanceof HostError)) return undefined;
  return cause.code === "model-missing" || cause.code === "agent-missing"
    ? "model_unresolved"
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
  agentId: string,
  read: AgentDefinitionRead | undefined,
  t: Translator,
): AgentDefinitionRead {
  if (read === undefined) {
    throw new HostError(
      "agent-missing",
      t("无法一次性运行：数据根上没有 id 为「{agentId}」的助手定义", {
        agentId,
      }),
      { entity: "agent", agentId },
    );
  }
  return read;
}
