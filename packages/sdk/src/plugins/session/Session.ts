import {
  Agent,
  AgentError,
  AgentNS,
  callKeyOf,
  inboxEntryMessage,
  keepsAbortedAnswer,
  madeResult,
  owesToolResults,
  resultKeyOf,
  toolCallsOf,
} from "@ai-zen/agents-core";
import type {
  AbortedStrategy,
  ChatParams,
  Model,
  Tool,
  ToolDeclaration,
} from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { logIfSlow } from "../../app/ports.js";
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

  lastActiveAt: number;

  private pendingRemovals: { message_id: string; at: number }[] = [];

  private removalOrder: Map<string, number> | undefined;

  private removalFlushQueued = false;

  private ledgerChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly app: SessionDeps,
    readonly id: string,
    cwd: string,
    model: Model,

    params: ChatParams,

    tools: readonly Tool[],

    sent_tools: readonly ToolDeclaration[],
  ) {
    const settings = app.settings.scoped({ cwd });
    this.agent = new Agent({
      model,
      params,

      messages: [],

      tools: [...tools],

      sent_tools: [...sent_tools],
      lifetime: "resident",

      session_id: id,
      cwd,
      aborted_strategy: settings.aborted_strategy,
    });
    this.lastActiveAt = this.app.clock.now();

    app.sessions.onRowChanged(id, (row) => {
      this.emitUpdate({
        sessionUpdate: "_session",
        session: sessionViewOf(
          this.app.rows.claims("session"),
          row,
          this,
          this.app.sessions.isAttended(this.id),
        ),
      });
    });
  }

  async kill(options?: KillOptions): Promise<void> {
    this.agent.kill();

    if (options?.keepQueue !== true) await this.store.sessionInbox.clear(this.id);
    this.app.sessions.forget(this.id);
  }

  async killAndWait(options?: KillOptions): Promise<void> {
    if (this.dead) {
      await this.kill(options);
      return;
    }
    const settled = new Promise<void>((resolve) => {
      const off = this.onClosed(() => {
        off();
        resolve();
      });
    });
    await this.kill(options);
    await settled;
  }

  private get store() {
    return this.app.store;
  }

  async row(): Promise<SessionRow | undefined> {
    return await this.app.sessions.row(this.id);
  }

  isHandingOff(): boolean {
    return this.app.sessions.isHandingOff(this.id);
  }

  async restore(): Promise<void> {
    const history = await this.restoreHistory();
    await this.restoreQueued(await this.store.sessionInbox.listBySession(this.id), history);
  }

  async restoreHistory(): Promise<AgentNS.Message[]> {
    const rows = await this.store.sessionMessages.listBySession(this.id);
    await this.markInterrupted(rows);
    const supplied = await this.supplyLostToolResults(rows);

    const history: AgentNS.Message[] = [];
    for (const row of rows) history.push(row, ...(supplied.get(row.id) ?? []));

    for (const message of history) this.agent.append(message);

    for (const row of rows) {
      for (const asset_id of assetIdsOf(blocksOf(row.content))) {
        await this.app.assets.remember(asset_id, this.agent.model.endpoint_id);
      }
    }
    return history;
  }

  // 上一趟进程留下的 pending / writing 等不到结果了：算作被中断，不是用户取消
  private async markInterrupted(rows: readonly MessageRow[]): Promise<void> {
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
      await this.store.sessionMessages.upsert(this.id, row);
    }
  }

  private async supplyLostToolResults(
    rows: readonly MessageRow[],
  ): Promise<Map<string, MessageRow[]>> {
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.role === AgentNS.Role.Tool || row.role === AgentNS.Role.Function) {
        seen.add(resultKeyOf(row));
      }
    }

    const supplied = new Map<string, MessageRow[]>();
    for (const row of rows) {
      if (!owesToolResults(row)) continue;
      const missing = toolCallsOf(row).filter((call) => !seen.has(callKeyOf(call)));
      if (missing.length === 0) continue;

      for (const call of missing) seen.add(callKeyOf(call));
      const placeholders = missing.map((call) =>
        madeResult(call, LOST_TOOL_RESULT_REASON, this.app.ids.next(), this.app.clock.now()),
      );
      supplied.set(row.id, placeholders);
      await this.store.batch(async () => {
        await this.store.sessionMessages.insertAfter(this.id, row.id, placeholders);
      });
    }
    return supplied;
  }

  async restoreQueued(
    entries: readonly InboxEntry[],
    history?: readonly AgentNS.Message[],
  ): Promise<void> {
    const queued: InboxEntry[] = [];
    for (const entry of entries) {
      if ((await this.store.sessionMessages.get(entry.id)) === undefined) queued.push(entry);
      else await this.store.sessionInbox.delete(entry.id);
    }
    if (queued.length > 0) {
      this.agent.restore(queued.map(queuedEntry));
      return;
    }
    if (
      owesRound(
        history ?? (await this.store.sessionMessages.listBySession(this.id)),
        this.agent.aborted_strategy,
      )
    )
      this.agent.send();
  }

  private enqueueLedger(what: string, work: () => Promise<void>): void {
    const run = this.ledgerChain.then(work);
    this.ledgerChain = run.catch((cause: unknown) => {
      this.app.log.error(`${what}: ${describe(cause)}`);
    });
  }

  private notifyRuntime(): void {
    void this.app.sessions.noteRuntime(this.id).catch((cause: unknown) => {
      this.app.log.error(
        `Cannot announce the runtime state of session "${this.id}": ${describe(cause)}`,
      );
    });
  }

  private touchAndNote(): void {
    void this.app.sessions.touch(this.id).catch((cause: unknown) => {
      this.app.log.error(`Cannot touch session "${this.id}": ${describe(cause)}`);
    });
    this.notifyRuntime();
  }

  attach(): void {
    this.agent.use({
      onOuterLoopEnd: async () => {
        for (;;) {
          const chain = this.ledgerChain;
          await chain;
          if (chain === this.ledgerChain) return;
        }
      },
    });

    const agent = this.agent;
    const ledger = this.attachLedger();
    const activity = this.attachActivity();
    const lifecycle = this.attachLifecycle();
    const telemetry = this.attachTelemetry();

    agent.on("inbox-taken", ({ entries }) => {
      ledger.inboxTaken(entries);
      lifecycle.notifyRuntime();
      activity.active();
      telemetry.inboxChanged();
    });
    agent.on("inbox-added", () => {
      lifecycle.notifyRuntime();
      activity.active();
      telemetry.inboxChanged();
    });
    agent.on("inbox-cleared", () => {
      lifecycle.notifyRuntime();
      telemetry.inboxChanged();
    });

    agent.on("message-added", ({ message }) => {
      ledger.toolAdded(message);
      activity.active();
      telemetry.messageCreated(message);
    });
    agent.on("message-changed", ({ message }) => {
      ledger.messageChanged(message);
      telemetry.messageChanged(message);
    });
    agent.on("message-removed", ({ message }) => {
      ledger.messageRemoved(message);
      telemetry.messageRemoved(message);
    });

    agent.on("working", () => {
      activity.active();
      lifecycle.touchAndNote();
      telemetry.agentState("working");
    });
    agent.on("pending", () => {
      activity.active();
      lifecycle.notifyRuntime();
      telemetry.agentState("pending");
    });
    agent.on("idle", () => {
      activity.active();
      lifecycle.touchAndNote();
      telemetry.agentState("idle");
    });

    agent.on("inbox-input-paused", () => {
      lifecycle.notifyRuntime();
      telemetry.paused("input");
    });
    agent.on("inbox-input-resumed", () => {
      lifecycle.notifyRuntime();
      telemetry.paused("input");
    });
    agent.on("inbox-output-paused", () => {
      lifecycle.notifyRuntime();
      telemetry.paused("output");
    });
    agent.on("inbox-output-resumed", () => {
      lifecycle.notifyRuntime();
      telemetry.paused("output");
    });

    agent.on("outer-loop-start", () => lifecycle.loopStart());
    agent.on("failed", ({ error, answer }) => {
      lifecycle.failed(error);
      telemetry.agentFailed(error, answer);
    });
    agent.on("outer-loop-end", () => lifecycle.loopEnd());

    agent.on("stop", () => lifecycle.buried());
    agent.on("kill", () => lifecycle.buried());

    agent.on("start", () => telemetry.agentCreated());
    agent.on("delta", ({ answer }) => telemetry.messageDelta(answer));
    agent.on("denied", ({ hook, reason }) => telemetry.requestBlocked(hook, reason));
  }

  private attachLedger() {
    const claim = (message: AgentNS.Message): void => {
      if (!landsInLedger(message)) return;
      if (this.app.sessions.suppressesPersist(this.id)) return;

      this.enqueueLedger(
        `Cannot write message "${message.id}" of session "${this.id}" to the ledger`,
        async () => {
          if ((await this.store.sessionMessages.get(message.id)) !== undefined) return;

          const at = this.agent.messages.indexOf(message);
          const previous = at > 0 ? this.agent.messages[at - 1] : undefined;
          if (
            previous !== undefined &&
            (await this.store.sessionMessages.get(previous.id)) !== undefined
          ) {
            await this.store.sessionMessages.insertAfter(this.id, previous.id, [
              ledgerRowOf(message, undefined),
            ]);
            return;
          }
          await this.store.sessionMessages.upsert(this.id, ledgerRowOf(message, undefined));
        },
      );
    };

    return {
      inboxTaken: (entries: readonly AgentNS.InboxEntry[]): void => {
        this.enqueueLedger(
          `Cannot drop the taken inbox rows of session "${this.id}" from the ledger`,
          async () => {
            for (const entry of entries) {
              if (entry.content === undefined) continue;
              if (entry.message_id === undefined) continue;

              if ((await this.store.sessionMessages.get(entry.message_id)) === undefined) continue;
              await this.store.sessionInbox.delete(entry.message_id);
            }
          },
        );
      },
      // 工具结果一进历史就落账：等它跑完才落的话，中途插进来的用户消息会排到它前面，重载后 tool_calls 后面就跟不上结果了
      toolAdded: (message: AgentNS.Message): void => {
        if (message.role === AgentNS.Role.Tool || message.role === AgentNS.Role.Function) {
          claim(message);
        }
      },
      messageChanged: (message: AgentNS.Message): void => {
        if (this.app.sessions.suppressesPersist(this.id)) return;
        this.enqueueLedger(
          `Cannot rewrite message "${message.id}" of session "${this.id}" in the ledger`,
          async () => {
            const landing = await this.store.sessionMessages.get(message.id);
            if (landing === undefined && !landsInLedger(message)) return;
            await this.store.sessionMessages.upsert(this.id, ledgerRowOf(message, landing));
          },
        );
      },
      messageRemoved: (message: AgentNS.Message): void => {
        this.enqueueLedger(
          `Cannot delete message "${message.id}" of session "${this.id}" from the ledger`,
          async () => {
            const at = await this.orderOf(message.id);
            if (at === undefined) return;
            await this.store.sessionMessages.delete(message.id);
            this.noteRemoval(message.id, at);
          },
        );
      },
    };
  }

  private attachActivity() {
    return {
      active: (): void => {
        this.lastActiveAt = this.app.clock.now();
      },
    };
  }

  private attachLifecycle() {
    return {
      notifyRuntime: (): void => {
        this.notifyRuntime();
      },
      touchAndNote: (): void => {
        this.touchAndNote();
      },
      loopStart: (): void => {
        this.batchFailure = undefined;
      },
      failed: (error: unknown): void => {
        this.batchFailure = error;
      },
      loopEnd: (): void => {
        const failure = this.batchFailure;
        this.batchFailure = undefined;
        for (const listener of this.turnListeners) listener(failure);

        if (failure === undefined) this.app.sessions.titleInBackground(this.id);
      },
      buried: (): void => {
        if (this.dead) return;
        this.dead = true;

        emitFact(this.app.events, { name: "session.agentRemoved", session_id: this.id });
        for (const listener of this.closeListeners) listener();

        this.notifyRuntime();
      },
    };
  }

  private attachTelemetry() {
    const noteInbox = (): void => {
      emitFact(this.app.events, {
        name: "session.inboxChanged",
        session_id: this.id,
        queued: this.agent.inboxSize,
      });
    };

    const notePaused = (side: "input" | "output"): void => {
      emitFact(this.app.events, {
        name: "session.agentPaused",
        session_id: this.id,
        side,
        paused: side === "input" ? this.agent.isInboxInputPaused : this.agent.isInboxOutputPaused,
      });
    };

    return {
      inboxChanged: noteInbox,
      paused: notePaused,
      agentCreated: (): void => {
        emitFact(this.app.events, { name: "session.agentCreated", session_id: this.id });
      },
      agentState: (state: AgentNS.AgentState): void => {
        emitFact(this.app.events, { name: "session.agentState", session_id: this.id, state });
      },
      agentFailed: (error: unknown, answer: AgentNS.Message | undefined): void => {
        emitFact(this.app.events, {
          name: "session.agentFailed",
          session_id: this.id,
          message_id: answer?.id ?? null,
          code: error instanceof AgentError ? error.code : null,
          reason: error instanceof Error ? error.message : String(error),
        });
      },
      messageCreated: (message: AgentNS.Message): void => {
        emitFact(this.app.events, {
          name: "session.messageCreated",
          session_id: this.id,
          message_id: message.id,
          role: message.role,
        });
      },
      messageChanged: (message: AgentNS.Message): void => {
        emitFact(this.app.events, {
          name: "session.messageChanged",
          session_id: this.id,
          message_id: message.id,
          status: message.status,
        });
      },
      messageRemoved: (message: AgentNS.Message): void => {
        emitFact(this.app.events, {
          name: "session.messageRemoved",
          session_id: this.id,
          message_id: message.id,
        });
      },
      messageDelta: (answer: AgentNS.Message): void => {
        emitFact(this.app.events, {
          name: "session.messageDelta",
          session_id: this.id,
          message_id: answer.id,
        });
      },
      requestBlocked: (hook: string, reason: string): void => {
        if (hook !== "onInnerLoopStart") return;
        emitFact(this.app.events, {
          name: "session.requestBlocked",
          session_id: this.id,
          reason,
        });
      },
    };
  }

  async push(input: {
    content: AgentNS.MessageContent;
    idempotency_key?: string;

    priority?: "high" | "low";

    source?: AgentNS.MessageSource;
  }): Promise<{ message_id: string }> {
    const startedAt = this.app.clock.now();
    assertDeliverable(this.id, input.content, this.app.translator.t);

    if (this.agent.isInboxInputPaused) {
      throw new HostError(
        "input-paused",
        this.app.translator.t(
          'Cannot deliver a message to session "{session_id}": the input gate is closed and no new messages are accepted',
          { session_id: this.id },
        ),
        { entity: "session", session_id: this.id, reason: "input-paused" },
      );
    }
    const key = input.idempotency_key;
    if (key !== undefined) {
      const seen = await this.keyed(key);
      if (seen !== undefined) {
        if (!isSameContent(seen.content, input.content)) {
          throw new HostError(
            "idempotency-key-mismatch",
            this.app.translator.t(
              'Cannot deliver a message to session "{session_id}": idempotency_key "{key}" was already used for another message',
              { session_id: this.id, key },
            ),
            { entity: "session", session_id: this.id, field: "idempotency_key" },
          );
        }
        const now = this.app.clock.now();
        this.noteSlowPush(startedAt, now, now, now);
        return { message_id: seen.id };
      }
    }
    const keyedAt = this.app.clock.now();

    const message_id = this.app.ids.next();
    const at = this.app.clock.now();
    const entry: AgentNS.InboxEntryWithContent = {
      message_id,

      created_at: at,
      priority: input.priority ?? "high",
      source: input.source ?? { kind: "user" },
      content: input.content,
    };

    const message = inboxEntryMessage(entry);
    if (message === undefined) {
      throw new Error(
        this.app.translator.t(
          'Cannot deliver a message to session "{session_id}": this queued entry carries no content that can be written to the store',
          { session_id: this.id },
        ),
      );
    }

    if (!this.app.sessions.suppressesPersist(this.id)) {
      await this.store.batch(async () => {
        await this.store.sessionMessages.upsert(
          this.id,
          key === undefined ? message : { ...message, key },
        );
        await this.store.sessionInbox.insert(this.id, {
          id: message_id,

          content: entry.content,
          created_at: at,
          priority: entry.priority,
          source: entry.source,
          ...(key === undefined ? {} : { key }),
        });
      });
    }

    const persistedAt = this.app.clock.now();
    this.agent.send({
      message_id,
      priority: entry.priority,
      source: entry.source,
      content: entry.content,
    });
    this.noteSlowPush(startedAt, keyedAt, persistedAt, this.app.clock.now());
    return { message_id };
  }

  private noteSlowPush(
    startedAt: number,
    keyedAt: number,
    persistedAt: number,
    sentAt: number,
  ): void {
    const total = sentAt - startedAt;
    logIfSlow(this.app.log, total, () =>
      this.app.translator.t(
        'Delivering a message to session "{session_id}" took {total} ms (dedupe {keyed} ms, persist {persist} ms, enqueue {queue} ms)',
        {
          session_id: this.id,
          total,
          keyed: keyedAt - startedAt,
          persist: persistedAt - keyedAt,
          queue: sentAt - persistedAt,
        },
      ),
    );
  }

  async clearInbox(): Promise<number> {
    this.agent.clearInbox();
    return await this.store.sessionInbox.clear(this.id);
  }

  async inboxEntries(): Promise<WireInboxEntry[]> {
    await this.ledgerChain;
    return inboxEntriesOf(await this.store.sessionInbox.listBySession(this.id));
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

  private async orderOf(message_id: string): Promise<number | undefined> {
    const order =
      this.removalOrder ??
      new Map(
        (await this.store.sessionMessages.listBySession(this.id)).map((row, at) => [row.id, at]),
      );
    this.removalOrder = order;
    return order.get(message_id);
  }

  private noteRemoval(message_id: string, at: number): void {
    this.pendingRemovals.push({ message_id, at });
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
    let head: { message_id: string; at: number } | undefined;
    let count = 0;
    for (const item of pending) {
      if (head !== undefined && item.at === head.at + count) {
        count += 1;
        continue;
      }
      if (head !== undefined) this.sendRemoval(head.message_id, count);
      head = item;
      count = 1;
    }
    if (head !== undefined) this.sendRemoval(head.message_id, count);
  }

  private sendRemoval(message_id: string, removed: number): void {
    this.emitUpdate({ sessionUpdate: "_message_removed", message_id, removed });
  }

  private async keyed(
    key: string,
  ): Promise<{ id: string; content: AgentNS.MessageContent | undefined } | undefined> {
    for (const entry of await this.store.sessionInbox.listBySession(this.id)) {
      if (entry.key === key) return { id: entry.id, content: entry.content };
    }
    const row = await this.store.sessionMessages.byKey(this.id, key);
    return row === undefined ? undefined : { id: row.id, content: row.content };
  }
}

function landsInLedger(message: AgentNS.Message): boolean {
  return message.role === "assistant" || message.role === "tool" || message.role === "function";
}

function queuedEntry(entry: InboxEntry): AgentNS.InboxEntryWithContent {
  return {
    message_id: entry.id,
    created_at: entry.created_at,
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

const LOST_TOOL_RESULT_REASON =
  "This tool result was not persisted: the previous process was gone before it finished writing it";

function assertDeliverable(
  session_id: string,
  content: AgentNS.MessageContent,
  t: Translator,
): void {
  if (typeof content === "string" && content.trim() === "") {
    throw new HostError(
      "input-invalid",
      t('Cannot deliver a message to session "{session_id}": the content is empty', { session_id }),
      {
        entity: "session",
        session_id,
        field: "content",
      },
    );
  }
  assertAssetCount(session_id, content, t);
}

function assertAssetCount(
  session_id: string,
  content: AgentNS.MessageContent,
  t: Translator,
): void {
  const count = blocksOf(content).filter((block) => block.type === "asset").length;
  if (count <= MAX_ASSETS_PER_MESSAGE) return;
  throw new HostError(
    "asset-count-exceeded",
    t(
      'Cannot deliver a message to session "{session_id}": a single message may carry at most {max} images, and this one carries {count}',
      {
        session_id,
        max: MAX_ASSETS_PER_MESSAGE,
        count,
      },
    ),
    { entity: "session", session_id, field: "content", max: MAX_ASSETS_PER_MESSAGE, count },
  );
}

function contentKey(section: AgentNS.MessageContentSection): string {
  const copy = { ...section } as Record<string, unknown>;
  delete copy.index;
  return JSON.stringify(copy);
}

function isSameContent(
  landed: AgentNS.MessageContent | undefined,
  asked: AgentNS.MessageContent,
): boolean {
  const before = blocksOf(landed).map(contentKey);
  const after = blocksOf(asked).map(contentKey);
  if (before.length !== after.length) return false;
  return before.every((key, at) => key === after[at]);
}
