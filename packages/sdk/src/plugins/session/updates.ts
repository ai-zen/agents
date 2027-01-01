import AsyncQueue from "@ai-zen/async-queue";
import { z } from "zod";

import { AgentError, AgentNS } from "@ai-zen/agents-core";

import { borrowedSchema } from "../trpc/schema.js";
import { asyncTaskSchema, type AsyncTaskRow } from "../async-tasks/records.js";
import { formRequestSchema } from "../form/types.js";
import { noticeRowSchema } from "../notice/records.js";
import type { InboxEntry } from "../../store/Store.js";
import type { RowCells } from "../../app/Rows.js";
import type { Log } from "../../app/ports.js";
import { describe } from "../../app/document.js";
import { SubscriptionBag } from "./subscriptions.js";

import { sessionViewSchema, sessionViewOf, type SessionRow } from "./records.js";
import type { Session } from "./Session.js";

export const stopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
  "error",
]);

export const textBlockSchema = z.object({ type: z.literal("text"), text: z.string() });

export const messageContentSchema = z.union([
  z.string(),
  z.array(borrowedSchema<AgentNS.MessageContentSection>()),
]);

const errorSchema = z.object({ code: z.string(), message: z.string() });

type SessionError = z.infer<typeof errorSchema>;

export const inboxEntrySchema = z.object({
  message_id: z.string(),

  created_at: z.number(),
  priority: z.enum(["high", "low"]),

  source: borrowedSchema<AgentNS.MessageSource>().optional(),

  content: messageContentSchema,
});

export type WireInboxEntry = z.infer<typeof inboxEntrySchema>;

export function inboxEntriesOf(entries: readonly InboxEntry[]): WireInboxEntry[] {
  return entries.map((entry) => ({
    message_id: entry.id,
    created_at: entry.created_at,
    priority: entry.priority,
    source: entry.source,
    content: entry.content,
  }));
}

export function blocksOf(
  content: AgentNS.MessageContent | undefined,
): AgentNS.MessageContentSection[] {
  if (content === undefined) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];
  return [...content];
}

function textOfChunk(chunk: unknown): string | undefined {
  if (typeof chunk !== "object" || chunk === null) return undefined;
  if (!("content" in chunk)) return undefined;
  const content = chunk.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  let text = "";
  for (const section of content) {
    if (typeof section !== "object" || section === null) continue;
    if (!("type" in section) || section.type !== "text") continue;
    if (!("text" in section) || typeof section.text !== "string") continue;
    text += section.text;
  }
  return text === "" ? undefined : text;
}

export const sessionUpdateSchema = z.discriminatedUnion("sessionUpdate", [
  z.object({
    sessionUpdate: z.literal("user_message"),
    message: borrowedSchema<AgentNS.Message>(),
  }),

  z.object({
    sessionUpdate: z.literal("agent_message_chunk"),
    message_id: z.string(),
    content: textBlockSchema,
  }),

  z.object({
    sessionUpdate: z.literal("agent_thought_chunk"),
    message_id: z.string(),
    content: textBlockSchema,
  }),

  z.object({
    sessionUpdate: z.literal("agent_message"),
    message: borrowedSchema<AgentNS.Message>(),
  }),
  z.object({
    sessionUpdate: z.literal("state_update"),

    state: z.enum(AgentNS.AGENT_STATES),
    stopReason: stopReasonSchema.optional(),

    error: errorSchema.optional(),
  }),

  z.object({
    sessionUpdate: z.literal("_message_removed"),

    message_id: z.string(),

    removed: z.number(),
  }),

  z.object({
    sessionUpdate: z.literal("_notice"),
    notice: noticeRowSchema,
  }),

  z.object({
    sessionUpdate: z.literal("_handoff"),
    handing_off: z.boolean(),
  }),

  z.object({
    sessionUpdate: z.literal("_request_open"),
    message_id: z.string(),
  }),

  z.object({
    sessionUpdate: z.literal("_inbox"),

    entries: z.array(inboxEntrySchema),
  }),

  z.object({
    sessionUpdate: z.literal("_paused"),
    side: z.enum(["input", "output"]),

    paused: z.boolean(),
  }),

  z.object({
    sessionUpdate: z.literal("_session"),

    session: sessionViewSchema.nullable(),
  }),

  z.object({
    sessionUpdate: z.literal("_form"),

    forms: z.array(formRequestSchema),
  }),

  z.object({
    sessionUpdate: z.literal("_async_tasks"),

    tasks: z.array(asyncTaskSchema),
  }),
]);

export const sessionUpdateFrameSchema = z.object({
  session_id: z.string(),
  update: sessionUpdateSchema,
});

export type StopReason = z.infer<typeof stopReasonSchema>;
export type SessionUpdate = z.infer<typeof sessionUpdateSchema>;
export type SessionUpdateFrame = z.infer<typeof sessionUpdateFrameSchema>;

type StateUpdatePayload = Omit<
  Extract<SessionUpdate, { sessionUpdate: "state_update" }>,
  "sessionUpdate" | "state"
> & { readonly state: AgentNS.AgentState };

function stopReasonOf(message: AgentNS.Message): StopReason {
  if (message.status === AgentNS.MessageStatus.Aborted) return "cancelled";
  if (message.finish_reason === AgentNS.FinishReason.Length) return "max_tokens";
  if (message.finish_reason === AgentNS.FinishReason.ContentFilter) return "refusal";
  return "end_turn";
}

function errorOf(cause: unknown): SessionError {
  if (cause instanceof AgentError) return { code: cause.code, message: cause.message };
  if (cause instanceof Error) return { code: "internal", message: cause.message };
  return { code: "internal", message: String(cause) };
}

function carriesWholeMessage(chunk: unknown): boolean {
  if (typeof chunk !== "object" || chunk === null) return false;
  const delta = chunk as AgentNS.Delta;
  return (
    delta.tool_calls !== undefined ||
    delta.function_call !== undefined ||
    delta.finish_reason !== undefined ||
    delta.usage !== undefined ||
    delta.status !== undefined ||
    delta.hidden !== undefined ||
    delta.omit !== undefined
  );
}

export function sessionFrameOf(
  session_id: string,
  claims: readonly RowCells[],
  row: SessionRow | undefined,
  session: Session | undefined,
  attended: boolean,
  log: Log,
): SessionUpdateFrame | undefined {
  try {
    return {
      session_id,
      update: {
        sessionUpdate: "_session",
        session: row === undefined ? null : sessionViewOf(claims, row, session, attended),
      },
    };
  } catch (cause) {
    log.warn(
      `Cannot announce the end of the update stream of session "${session_id}": ${describe(cause)}`,
    );
    return undefined;
  }
}

class UpdatePublisher {
  private readonly queue = new AsyncQueue<SessionUpdateFrame>();

  private readonly bag = new SubscriptionBag();

  private stopReason: StopReason | undefined;

  private reported: AgentNS.AgentState | undefined;

  private readonly pendingWhole = new Set<AgentNS.Message>();

  private wholeFlushQueued = false;

  private inboxFlushQueued = false;

  constructor(
    private readonly session: Session,
    private readonly session_id: string,
    private readonly asyncTasksOf: () => readonly AsyncTaskRow[],
  ) {
    this.subscribe();
    this.seed();
  }

  frames(): AsyncIterable<SessionUpdateFrame> {
    return this.queue;
  }

  dispose(): void {
    this.bag.dispose();
  }

  private send(update: SessionUpdate): void {
    this.queue.push({ session_id: this.session_id, update });
  }

  private sendState(update: StateUpdatePayload): void {
    if (this.reported === update.state) return;
    this.reported = update.state;
    this.send({ sessionUpdate: "state_update", ...update });
  }

  private sendWorking(): void {
    this.sendState({ state: "working" });
  }

  private sendPending(): void {
    this.sendState({ state: "pending" });
  }

  private sendIdle(reason: StopReason | undefined, error?: SessionError): void {
    if (error !== undefined) {
      this.sendState({ state: "idle", stopReason: "error", error });
      return;
    }
    this.sendState({ state: "idle", stopReason: reason });
  }

  private sendWholeSoon(message: AgentNS.Message): void {
    this.pendingWhole.add(message);
    if (this.wholeFlushQueued) return;
    this.wholeFlushQueued = true;
    queueMicrotask(() => {
      this.wholeFlushQueued = false;
      const batch = [...this.pendingWhole];
      this.pendingWhole.clear();

      for (const message of batch) this.send({ sessionUpdate: "agent_message", message });
    });
  }

  private sendMessage(message: AgentNS.Message): void {
    this.send({ sessionUpdate: "agent_message", message });
  }

  private noteInboxChange(): void {
    if (this.inboxFlushQueued) return;
    this.inboxFlushQueued = true;
    setImmediate(() => {
      this.inboxFlushQueued = false;

      void this.session
        .inboxEntries()
        .then((entries) => {
          this.send({ sessionUpdate: "_inbox", entries });
        })
        .catch(() => undefined);
    });
  }

  private sendPaused(side: "input" | "output"): void {
    this.send({
      sessionUpdate: "_paused",
      side,
      paused:
        side === "input"
          ? this.session.agent.isInboxInputPaused
          : this.session.agent.isInboxOutputPaused,
    });
  }

  private noteTurnReason(message: AgentNS.Message): void {
    this.stopReason = stopReasonOf(message);
  }

  private seed(): void {
    const agent = this.session.agent;
    if (agent.state === "working") this.sendWorking();
    else if (agent.state === "pending") this.sendPending();
    else this.sendIdle(undefined);
    this.send({ sessionUpdate: "_async_tasks", tasks: [...this.asyncTasksOf()] });
  }

  private subscribe(): void {
    const agent = this.session.agent;

    this.bag.add(
      agent.on("delta", ({ chunk, answer }) => {
        const reasoning = (chunk as AgentNS.Delta | undefined)?.reasoning?.text;
        if (reasoning !== undefined && reasoning !== "") {
          this.send({
            sessionUpdate: "agent_thought_chunk",
            message_id: answer.id,
            content: { type: "text", text: reasoning },
          });
        }
        const text = textOfChunk(chunk);

        if (text !== undefined) {
          this.send({
            sessionUpdate: "agent_message_chunk",
            message_id: answer.id,
            content: { type: "text", text },
          });
        }
        if (carriesWholeMessage(chunk)) this.sendWholeSoon(answer);
      }),
    );

    this.bag.add(
      agent.on("request-open", ({ answer }) => {
        this.send({ sessionUpdate: "_request_open", message_id: answer.id });
      }),
    );

    this.bag.add(agent.on("inbox-added", () => this.noteInboxChange()));
    this.bag.add(agent.on("inbox-taken", () => this.noteInboxChange()));
    this.bag.add(agent.on("inbox-cleared", () => this.noteInboxChange()));

    this.bag.add(agent.on("inbox-input-paused", () => this.sendPaused("input")));
    this.bag.add(agent.on("inbox-input-resumed", () => this.sendPaused("input")));
    this.bag.add(agent.on("inbox-output-paused", () => this.sendPaused("output")));
    this.bag.add(agent.on("inbox-output-resumed", () => this.sendPaused("output")));

    this.bag.add(
      agent.on("message-added", ({ message }) => {
        if (message.role === AgentNS.Role.User) {
          this.send({ sessionUpdate: "user_message", message });
          return;
        }
        this.sendMessage(message);
      }),
    );

    this.bag.add(
      agent.on("message-changed", ({ message }) => {
        if (message.role === AgentNS.Role.Assistant) this.noteTurnReason(message);
        this.sendMessage(message);
      }),
    );

    this.bag.add(
      agent.on("response-finished", ({ answer }) => {
        this.sendMessage(answer);
      }),
    );

    this.bag.add(
      agent.on("working", () => {
        this.stopReason = undefined;
        this.sendWorking();
      }),
    );
    this.bag.add(agent.on("pending", () => this.sendPending()));
    this.bag.add(agent.on("idle", () => this.sendIdle(undefined)));

    this.bag.add(
      this.session.onTurnEnded((failure) => {
        if (failure === undefined) {
          this.sendIdle(this.stopReason ?? "end_turn");
          return;
        }

        this.sendIdle("error", errorOf(failure));
      }),
    );

    this.bag.add(
      this.session.onClosed(() => {
        this.queue.done();
      }),
    );

    this.bag.add(this.session.onUpdate((update) => this.send(update)));
  }
}

export async function* sessionUpdates(
  session: Session,
  session_id: string,
  asyncTasksOf: () => readonly AsyncTaskRow[],
): AsyncIterable<SessionUpdateFrame> {
  const publisher = new UpdatePublisher(session, session_id, asyncTasksOf);
  try {
    for await (const frame of publisher.frames()) yield frame;
  } finally {
    publisher.dispose();
  }
}
