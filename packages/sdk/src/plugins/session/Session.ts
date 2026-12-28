import { resolve } from "node:path";

import {
  Agent,
  AgentError,
  AgentNS,
  inboxEntryMessage,
  isSendableCall,
  keepsAbortedAnswer,
} from "@ai-zen/agents-core";
import type {
  AbortedStrategy,
  ChatParams,
  Model,
  Tool,
  ToolDeclaration,
} from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import { assetIdsOf } from "../asset/Assets.js";
import { emitFact } from "../../app/events.js";
import { HostError } from "../../app/errors.js";
import type { InboxEntry, MessageRow } from "../../store/Store.js";
import type { SessionRow } from "./records.js";
import { sessionViewOf } from "./records.js";
import { blocksOf, inboxEntriesOf, type SessionUpdate, type WireInboxEntry } from "./updates.js";

export type SessionDeps = Pick<
  App,
  | "sessions"
  | "store"
  | "assets"
  | "settings"
  | "rows"
  | "events"
  | "clock"
  | "ids"
  | "log"
  | "translator"
>;

export interface KillOptions {
  readonly keepQueue?: boolean;
}

export class Session {
  readonly agent: Agent;

  private readonly turnListeners = new Set<(failure: unknown) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly updateListeners = new Set<(update: SessionUpdate) => void>();

  private batchFailure: unknown;

  private dead = false;

  private pendingRemovals: { messageId: string; at: number }[] = [];

  private removalOrder: Map<string, number> | undefined;

  private removalFlushQueued = false;

  constructor(
    private readonly app: SessionDeps,
    readonly id: string,
    model: Model,

    params: ChatParams,

    tools: readonly Tool[],

    sentTools: readonly ToolDeclaration[],
  ) {
    const cwd = this.workspaceCwd();
    const settings = app.settings.scoped({ cwd });
    this.agent = new Agent({
      model,
      params,

      messages: [],

      tools: [...tools],

      sentTools: [...sentTools],
      lifetime: "resident",

      sessionId: id,
      cwd,
      abortedStrategy: settings.abortedStrategy,
    });

    app.sessions.onRowChanged(id, (row) => {
      this.emitUpdate({
        sessionUpdate: "_session",
        session: sessionViewOf(this.app.rows.claims("session"), row, this),
      });
    });
  }

  kill(options?: KillOptions): void {
    this.agent.kill();

    if (options?.keepQueue !== true) this.store.sessionInbox.clear(this.id);
    this.app.sessions.forget(this.id);
  }

  async killAndWait(options?: KillOptions): Promise<void> {
    if (this.dead) {
      this.kill(options);
      return;
    }
    const settled = new Promise<void>((resolve) => {
      const off = this.onClosed(() => {
        off();
        resolve();
      });
    });
    this.kill(options);
    await settled;
  }

  private get store() {
    return this.app.store;
  }

  row(): SessionRow | undefined {
    return this.app.sessions.row(this.id);
  }

  isHandingOff(): boolean {
    return this.app.sessions.isHandingOff(this.id);
  }

  async restore(): Promise<void> {
    const history = await this.restoreHistory();
    this.restoreQueued(this.store.sessionInbox.listBySession(this.id), history);
  }

  async restoreHistory(): Promise<AgentNS.Message[]> {
    const rows = this.store.sessionMessages.listBySession(this.id);
    this.markInterrupted(rows);
    const supplied = this.supplyLostToolResults(rows);

    const history: AgentNS.Message[] = [];
    for (const row of rows) history.push(row, ...(supplied.get(row.id) ?? []));

    for (const message of history) this.agent.append(message);

    for (const row of rows) {
      for (const assetId of assetIdsOf(blocksOf(row.content))) {
        await this.app.assets.remember(assetId, this.agent.model.endpointId);
      }
    }
    return history;
  }

  // 上一趟进程留下的 pending / writing 等不到结果了：算作被中断，不是用户取消
  private markInterrupted(rows: readonly MessageRow[]): void {
    for (const row of rows) {
      if (
        row.status !== AgentNS.MessageStatus.Pending &&
        row.status !== AgentNS.MessageStatus.Writing
      ) {
        continue;
      }
      row.status = AgentNS.MessageStatus.Aborted;
      if (row.role === AgentNS.Role.Tool || row.role === AgentNS.Role.Function) {
        row.content = LOST_TOOL_RESULT_REASON;
      }
      this.store.sessionMessages.upsert(this.id, row);
    }
  }

  private supplyLostToolResults(rows: readonly MessageRow[]): Map<string, MessageRow[]> {
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.role === AgentNS.Role.Tool || row.role === AgentNS.Role.Function) {
        seen.add(resultKeyOf(row));
      }
    }

    const supplied = new Map<string, MessageRow[]>();
    for (const row of rows) {
      if (!owesResults(row)) continue;
      const missing = callsOf(row).filter((call) => !seen.has(callKeyOf(call)));
      if (missing.length === 0) continue;

      for (const call of missing) seen.add(callKeyOf(call));
      const placeholders = missing.map((call) =>
        placeholderRowOf(call, LOST_TOOL_RESULT_REASON, this.app.ids.next(), this.app.clock.now()),
      );
      supplied.set(row.id, placeholders);
      this.store.batch(() => {
        this.store.sessionMessages.insertAfter(this.id, row.id, placeholders);
      });
    }
    return supplied;
  }

  restoreQueued(
    entries: readonly InboxEntry[],
    history: readonly AgentNS.Message[] = this.store.sessionMessages.listBySession(this.id),
  ): void {
    const queued: InboxEntry[] = [];
    for (const entry of entries) {
      if (this.store.sessionMessages.get(entry.id) === undefined) queued.push(entry);
      else this.store.sessionInbox.delete(entry.id);
    }
    if (queued.length > 0) {
      this.agent.restore(queued.map(queuedEntry));
      return;
    }
    if (owesRound(history, this.agent.abortedStrategy)) this.agent.send();
  }

  attach(): void {
    this.agent.on("inbox-taken", ({ entries }) => {
      try {
        for (const entry of entries) {
          if (entry.content === undefined) continue;
          if (entry.messageId === undefined) continue;

          if (this.store.sessionMessages.get(entry.messageId) === undefined) continue;
          this.store.sessionInbox.delete(entry.messageId);
        }
      } catch (cause) {
        this.app.log.error(
          `Cannot drop the taken inbox rows of session "${this.id}" from the ledger: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }

      this.app.sessions.noteRuntime(this.id);
    });

    this.agent.on("inbox-added", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("inbox-cleared", () => {
      this.app.sessions.noteRuntime(this.id);
    });

    const claim = (message: AgentNS.Message): void => {
      if (!landsInLedger(message)) return;
      if (this.app.sessions.suppressesPersist(this.id)) return;

      if (this.store.sessionMessages.get(message.id) !== undefined) return;

      const at = this.agent.messages.indexOf(message);
      const previous = at > 0 ? this.agent.messages[at - 1] : undefined;
      if (previous !== undefined && this.store.sessionMessages.get(previous.id) !== undefined) {
        this.store.sessionMessages.insertAfter(this.id, previous.id, [
          ledgerRowOf(message, undefined),
        ]);
        return;
      }
      this.store.sessionMessages.upsert(this.id, ledgerRowOf(message, undefined));
    };

    // 工具结果一进历史就落账：等它跑完才落的话，中途插进来的用户消息会排到它前面，重载后 tool_calls 后面就跟不上结果了
    this.agent.on("message-added", ({ message }) => {
      if (message.role === AgentNS.Role.Tool || message.role === AgentNS.Role.Function) {
        claim(message);
      }
    });
    this.agent.on("message-finished", ({ message }) => claim(message));

    this.agent.on("message-changed", ({ message }) => {
      const landing = this.store.sessionMessages.get(message.id);

      if (landing === undefined && !landsInLedger(message)) return;

      if (this.app.sessions.suppressesPersist(this.id)) return;
      try {
        this.store.sessionMessages.upsert(this.id, ledgerRowOf(message, landing));
      } catch (cause) {
        this.app.log.error(
          `Cannot rewrite message "${message.id}" of session "${this.id}" in the ledger: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
    });

    this.agent.on("message-removed", ({ message }) => {
      const at = this.orderOf(message.id);
      if (at === undefined) return;
      try {
        this.store.sessionMessages.delete(message.id);
      } catch (cause) {
        this.app.log.error(
          `Cannot delete message "${message.id}" of session "${this.id}" from the ledger: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
        return;
      }
      this.noteRemoval(message.id, at);
    });

    this.agent.on("working", () => {
      this.touch();
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("pending", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("idle", () => {
      this.app.sessions.noteRuntime(this.id);
    });

    this.agent.on("inbox-input-paused", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("inbox-input-resumed", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("inbox-output-paused", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("inbox-output-resumed", () => {
      this.app.sessions.noteRuntime(this.id);
    });

    this.agent.on("outer-loop-start", () => {
      this.batchFailure = undefined;
    });
    this.agent.on("failed", ({ error }) => {
      this.batchFailure = error;
    });
    this.agent.on("outer-loop-end", () => {
      const failure = this.batchFailure;
      this.batchFailure = undefined;
      for (const listener of this.turnListeners) listener(failure);

      if (failure === undefined) this.app.sessions.titleInBackground(this.id);
    });

    const buried = (): void => {
      if (this.dead) return;
      this.dead = true;

      emitFact(this.app.events, { name: "session.agentRemoved", sessionId: this.id });
      for (const listener of this.closeListeners) listener();

      this.app.sessions.noteRuntime(this.id);
    };
    this.agent.on("stop", buried);
    this.agent.on("kill", buried);

    this.agent.on("start", () => {
      emitFact(this.app.events, { name: "session.agentCreated", sessionId: this.id });
    });

    for (const state of ["working", "pending", "idle"] as const) {
      this.agent.on(state, () => {
        emitFact(this.app.events, { name: "session.agentState", sessionId: this.id, state });
      });
    }

    const notePaused = (side: "input" | "output"): void => {
      emitFact(this.app.events, {
        name: "session.agentPaused",
        sessionId: this.id,
        side,
        paused: side === "input" ? this.agent.isInboxInputPaused : this.agent.isInboxOutputPaused,
      });
    };
    this.agent.on("inbox-input-paused", () => notePaused("input"));
    this.agent.on("inbox-input-resumed", () => notePaused("input"));
    this.agent.on("inbox-output-paused", () => notePaused("output"));
    this.agent.on("inbox-output-resumed", () => notePaused("output"));

    this.agent.on("failed", ({ error, message }) => {
      emitFact(this.app.events, {
        name: "session.agentFailed",
        sessionId: this.id,
        messageId: message?.id ?? null,
        code: error instanceof AgentError ? error.code : null,
        reason: error.message,
      });
    });
    this.agent.on("message-added", ({ message }) => {
      emitFact(this.app.events, {
        name: "session.messageCreated",
        sessionId: this.id,
        messageId: message.id,
        role: message.role,
      });
    });

    this.agent.on("message-changed", ({ message }) => {
      emitFact(this.app.events, {
        name: "session.messageChanged",
        sessionId: this.id,
        messageId: message.id,
        status: message.status,
      });
    });

    this.agent.on("message-finished", ({ message }) => {
      emitFact(this.app.events, {
        name: "session.messageFinished",
        sessionId: this.id,
        messageId: message.id,
        status: message.status,
      });
    });
    this.agent.on("message-removed", ({ message }) => {
      emitFact(this.app.events, {
        name: "session.messageRemoved",
        sessionId: this.id,
        messageId: message.id,
      });
    });

    this.agent.on("delta", ({ source }) => {
      emitFact(this.app.events, {
        name: "session.messageDelta",
        sessionId: this.id,
        messageId: source.message.id,
      });
    });

    const noteInbox = (): void => {
      emitFact(this.app.events, {
        name: "session.inboxChanged",
        sessionId: this.id,
        queued: this.agent.inboxSize,
      });
    };
    this.agent.on("inbox-added", noteInbox);
    this.agent.on("inbox-taken", noteInbox);
    this.agent.on("inbox-cleared", noteInbox);

    this.agent.on("denied", ({ hook, reason }) => {
      if (hook !== "onInnerLoopStart") return;
      emitFact(this.app.events, { name: "session.requestBlocked", sessionId: this.id, reason });
    });
  }

  push(input: {
    content: AgentNS.MessageContent;
    idempotencyKey?: string;

    priority?: "high" | "low";

    source?: AgentNS.MessageSource;
  }): { messageId: string } {
    assertDeliverable(this.id, input.content, this.app.translator.t);

    if (this.agent.isInboxInputPaused) {
      throw new HostError(
        "input-paused",
        this.app.translator.t(
          "无法向会话「{sessionId}」投递消息：输入开关已关闭，当前不接收新消息",
          { sessionId: this.id },
        ),
        { entity: "session", sessionId: this.id, reason: "input-paused" },
      );
    }
    const key = input.idempotencyKey;
    if (key !== undefined) {
      const seen = this.keyed(key);
      if (seen !== undefined) {
        if (!isSameContent(seen.content, input.content)) {
          throw new HostError(
            "idempotency-key-mismatch",
            this.app.translator.t(
              "无法向会话「{sessionId}」投递消息：idempotencyKey「{key}」已用于另一条消息",
              { sessionId: this.id, key },
            ),
            { entity: "session", sessionId: this.id, field: "idempotencyKey" },
          );
        }
        return { messageId: seen.id };
      }
    }

    const messageId = this.app.ids.next();
    const at = this.app.clock.now();
    const entry: AgentNS.InboxEntryWithContent = {
      messageId,

      createdAt: new Date(at).toISOString(),
      priority: input.priority ?? "high",
      source: input.source ?? { kind: "user" },
      content: input.content,
    };

    const message = inboxEntryMessage(entry);
    if (message === undefined) {
      throw new Error(
        this.app.translator.t(
          "无法向会话「{sessionId}」投递消息：该排队条目中没有可写入存储的正文",
          { sessionId: this.id },
        ),
      );
    }

    if (!this.app.sessions.suppressesPersist(this.id)) {
      this.store.batch(() => {
        this.store.sessionMessages.upsert(
          this.id,
          key === undefined ? message : { ...message, key },
        );
        this.store.sessionInbox.insert(this.id, {
          id: messageId,

          content: entry.content,
          createdAt: at,
          priority: entry.priority,
          source: entry.source,
          ...(key === undefined ? {} : { key }),
        });
      });
    }

    this.agent.send({
      messageId,
      priority: entry.priority,
      source: entry.source,
      content: entry.content,
    });
    return { messageId };
  }

  clearInbox(): number {
    this.agent.clearInbox();
    return this.store.sessionInbox.clear(this.id);
  }

  inboxEntries(): WireInboxEntry[] {
    return inboxEntriesOf(this.store.sessionInbox.listBySession(this.id));
  }

  onTurnEnded(listener: (failure: unknown) => void): () => void {
    this.turnListeners.add(listener);
    return () => {
      this.turnListeners.delete(listener);
    };
  }

  onClosed(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  onUpdate(listener: (update: SessionUpdate) => void): () => void {
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  emitUpdate(update: SessionUpdate): void {
    for (const listener of this.updateListeners) listener(update);
  }

  private orderOf(messageId: string): number | undefined {
    const order =
      this.removalOrder ??
      new Map(this.store.sessionMessages.listBySession(this.id).map((row, at) => [row.id, at]));
    this.removalOrder = order;
    return order.get(messageId);
  }

  private noteRemoval(messageId: string, at: number): void {
    this.pendingRemovals.push({ messageId, at });
    if (this.removalFlushQueued) return;
    this.removalFlushQueued = true;
    setImmediate(() => {
      this.removalFlushQueued = false;
      this.removalOrder = undefined;
      this.flushRemovals();
    });
  }

  private flushRemovals(): void {
    const pending = this.pendingRemovals;
    this.pendingRemovals = [];
    let head: { messageId: string; at: number } | undefined;
    let count = 0;
    for (const item of pending) {
      if (head !== undefined && item.at === head.at + count) {
        count += 1;
        continue;
      }
      if (head !== undefined) this.sendRemoval(head.messageId, count);
      head = item;
      count = 1;
    }
    if (head !== undefined) this.sendRemoval(head.messageId, count);
  }

  private sendRemoval(messageId: string, removed: number): void {
    this.emitUpdate({ sessionUpdate: "_message_removed", messageId, removed });
  }

  private keyed(
    key: string,
  ): { id: string; content: AgentNS.MessageContent | undefined } | undefined {
    for (const entry of this.store.sessionInbox.listBySession(this.id)) {
      if (entry.key === key) return { id: entry.id, content: entry.content };
    }
    const row = this.store.sessionMessages.byKey(this.id, key);
    return row === undefined ? undefined : { id: row.id, content: row.content };
  }

  private workspaceCwd(): string {
    const row = this.row();
    const workspace = row === undefined ? undefined : this.store.workspaces.get(row.workspaceId);
    if (workspace === undefined) {
      this.app.log.warn(
        this.app.translator.t(
          "无法确定会话「{id}」的工作区目录：它的行记录没有指向任何工作区，工具在当前目录「{cwd}」下运行",
          { id: this.id, cwd: process.cwd() },
        ),
      );
      return process.cwd();
    }
    return resolve(workspace.cwd);
  }

  private touch(): void {
    this.app.sessions.touch(this.id);
  }
}

function landsInLedger(message: AgentNS.Message): boolean {
  return message.role === "assistant" || message.role === "tool" || message.role === "function";
}

interface ToolCallKey {
  readonly id: string | undefined;
  readonly name: string | undefined;
}

function callsOf(message: AgentNS.Message): ToolCallKey[] {
  if (message.role !== AgentNS.Role.Assistant) return [];
  const calls = (message.tool_calls ?? []).filter(isSendableCall);
  if (calls.length > 0) return calls.map((call) => ({ id: call.id, name: call.function?.name }));
  const legacy = message.function_call;
  return legacy === undefined || legacy.name === undefined || legacy.name.trim() === ""
    ? []
    : [{ id: undefined, name: legacy.name }];
}

function callKeyOf(call: ToolCallKey): string {
  return call.id != null ? `id:${call.id}` : `fn:${call.name ?? ""}`;
}

function resultKeyOf(message: AgentNS.Message): string {
  return message.tool_call_id != null ? `id:${message.tool_call_id}` : `fn:${message.name ?? ""}`;
}

function owesResults(message: AgentNS.Message): boolean {
  return (
    message.role === AgentNS.Role.Assistant &&
    message.omit !== true &&
    (message.status === undefined || message.status === AgentNS.MessageStatus.Completed)
  );
}

function placeholderRowOf(
  call: ToolCallKey,
  reason: string,
  id: string,
  createdAt: number,
): MessageRow {
  if (call.id === undefined) {
    return {
      id,
      createdAt,
      role: AgentNS.Role.Function,
      name: call.name,
      content: reason,
      status: AgentNS.MessageStatus.Aborted,
    };
  }
  return {
    id,
    createdAt,
    role: AgentNS.Role.Tool,
    tool_call_id: call.id,
    name: call.name,
    content: reason,
    status: AgentNS.MessageStatus.Aborted,
  };
}

function queuedEntry(entry: InboxEntry): AgentNS.InboxEntryWithContent {
  return {
    messageId: entry.id,
    createdAt: new Date(entry.createdAt).toISOString(),
    priority: entry.priority,

    source: entry.source ?? { kind: "user" },
    content: entry.content,
  };
}

function ledgerRowOf(message: AgentNS.Message, landing: MessageRow | undefined): MessageRow {
  return {
    ...message,
    ...(landing?.key === undefined ? {} : { key: landing.key }),
  };
}

function owesRound(history: readonly AgentNS.Message[], strategy: AbortedStrategy): boolean {
  const tail = history.at(-1);
  if (tail === undefined) return false;
  switch (tail.role) {
    case AgentNS.Role.User:
      return tail.hidden !== true;
    case AgentNS.Role.Tool:
    case AgentNS.Role.Function:
      return true;

    case AgentNS.Role.System:
      return false;
    case AgentNS.Role.Assistant:
      if (tail.status === AgentNS.MessageStatus.Completed) return false;

      if (tail.status === AgentNS.MessageStatus.Aborted) {
        return !keepsAbortedAnswer(tail, strategy);
      }

      return true;

    case AgentNS.Role.Unknown:
      return true;
  }
}

const MAX_ASSETS_PER_MESSAGE = 4;

const LOST_TOOL_RESULT_REASON = "这条工具结果没有落盘：上一个进程在它写完之前就不在了";

function assertDeliverable(
  sessionId: string,
  content: AgentNS.MessageContent,
  t: Translator,
): void {
  if (typeof content === "string" && content.trim() === "") {
    throw new HostError(
      "input-invalid",
      t("无法向会话「{sessionId}」投递消息：正文为空", { sessionId }),
      {
        entity: "session",
        sessionId,
        field: "content",
      },
    );
  }
  assertAssetCount(sessionId, content, t);
}

function assertAssetCount(sessionId: string, content: AgentNS.MessageContent, t: Translator): void {
  const count = blocksOf(content).filter((block) => block.type === "image").length;
  if (count <= MAX_ASSETS_PER_MESSAGE) return;
  throw new HostError(
    "asset-count-exceeded",
    t("无法向会话「{sessionId}」投递消息：单条消息最多包含 {max} 张图片，该消息包含 {count} 张", {
      sessionId,
      max: MAX_ASSETS_PER_MESSAGE,
      count,
    }),
    { entity: "session", sessionId, field: "content", max: MAX_ASSETS_PER_MESSAGE, count },
  );
}

function isSameContent(
  landed: AgentNS.MessageContent | undefined,
  asked: AgentNS.MessageContent,
): boolean {
  const before = blocksOf(landed);
  const after = blocksOf(asked);
  if (before.length !== after.length) return false;
  for (let at = 0; at < before.length; at += 1) {
    const landedBlock = before[at];
    const askedBlock = after[at];
    if (landedBlock.type === "text") {
      if (askedBlock.type !== "text" || askedBlock.text !== landedBlock.text) return false;
      continue;
    }
    if (askedBlock.type !== "image" || askedBlock.assetId !== landedBlock.assetId) return false;
  }
  return true;
}
