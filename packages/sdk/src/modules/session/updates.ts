import { z } from "zod";

import { AgentError, AgentNS, type Agent } from "@ai-zen/agents-core";

import { borrowedSchema } from "../../link/Procedures.js";
import { formRequestSchema } from "../form/types.js";
import { noticeRowSchema } from "../notice/records.js";
import type { InboxEntry } from "../../store/Store.js";
import type { RowCells } from "../../app/Rows.js";
import type { Log } from "../../app/ports.js";

import { sessionViewSchema, sessionViewOf } from "./records.js";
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

  messageId: z.string(),

  createdAt: z.number(),
  priority: z.enum(["high", "low"]),

  source: borrowedSchema<AgentNS.MessageSource>().optional(),

  content: messageContentSchema,
});

export type WireInboxEntry = z.infer<typeof inboxEntrySchema>;

export function inboxEntriesOf(entries: readonly InboxEntry[]): WireInboxEntry[] {
  return entries.map((entry) => ({
    messageId: entry.id,
    createdAt: entry.createdAt,
    priority: entry.priority,
    source: entry.source,
    content: entry.content,
  }));
}

export function blocksOf(content: AgentNS.MessageContent | undefined): AgentNS.ContentBlock[] {
  if (content === undefined) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];
  const blocks: AgentNS.ContentBlock[] = [];
  for (const section of content) {
    if (section.type === "text") blocks.push({ type: "text", text: section.text });
    else if (section.type === "image") blocks.push(section);
  }
  return blocks;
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
    messageId: z.string(),
    content: textBlockSchema,
  }),

  z.object({
    sessionUpdate: z.literal("agent_thought_chunk"),
    messageId: z.string(),
    content: textBlockSchema,
  }),

  z.object({
    sessionUpdate: z.literal("agent_message"),
    message: borrowedSchema<AgentNS.Message>(),
  }),
  z.object({
    sessionUpdate: z.literal("state_update"),

    state: z.enum(["running", "pending", "idle", "unknown"]),
    stopReason: stopReasonSchema.optional(),

    error: errorSchema.optional(),
  }),

  z.object({
    sessionUpdate: z.literal("_message_removed"),

    messageId: z.string(),

    removed: z.number(),
  }),

  z.object({
    sessionUpdate: z.literal("_notice"),
    notice: noticeRowSchema,
  }),

  z.object({
    sessionUpdate: z.literal("_handoff"),
    handingOff: z.boolean(),
  }),

  z.object({
    sessionUpdate: z.literal("_request_open"),
    messageId: z.string(),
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
]);

export const sessionUpdateFrameSchema = z.object({
  sessionId: z.string(),
  update: sessionUpdateSchema,
});

export type StopReason = z.infer<typeof stopReasonSchema>;
export type SessionUpdate = z.infer<typeof sessionUpdateSchema>;
export type SessionUpdateFrame = z.infer<typeof sessionUpdateFrameSchema>;

type StateOnWire = "running" | "pending" | "idle";

type StateOnWireUpdate = Omit<
  Extract<SessionUpdate, { sessionUpdate: "state_update" }>,
  "sessionUpdate" | "state"
> & { readonly state: StateOnWire };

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

export async function* sessionUpdates(
  session: Session,
  sessionId: string,

  claims: readonly RowCells[],

  log: Log,
): AsyncIterable<SessionUpdateFrame> {
  const agent = session.agent;
  const queue: SessionUpdateFrame[] = [];
  let notify: (() => void) | undefined;
  let closed = false;

  let stopReason: StopReason | undefined;

  let reported: StateOnWire | undefined;

  const wakeUp = (): void => {
    const once = notify;
    notify = undefined;
    once?.();
  };

  const send = (update: SessionUpdate): void => {
    queue.push({ sessionId, update });
    wakeUp();
  };

  const sendState = (update: StateOnWireUpdate): void => {
    if (reported === update.state) return;
    reported = update.state;
    send({ sessionUpdate: "state_update", ...update });
  };

  const sendRunning = (): void => {
    sendState({ state: "running" });
  };

  const sendPending = (): void => {
    sendState({ state: "pending" });
  };

  const noteTurnReason = (message: AgentNS.Message): void => {
    stopReason = stopReasonOf(message);
  };

  const sendIdle = (reason: StopReason | undefined, error?: SessionError): void => {
    if (error !== undefined) {
      sendState({ state: "idle", stopReason: "error", error });
      return;
    }
    sendState({ state: "idle", stopReason: reason });
  };

  const pendingWhole = new Set<AgentNS.Message>();
  let wholeFlushQueued = false;
  const sendWholeSoon = (message: AgentNS.Message): void => {
    pendingWhole.add(message);
    if (wholeFlushQueued) return;
    wholeFlushQueued = true;
    queueMicrotask(() => {
      wholeFlushQueued = false;
      const batch = [...pendingWhole];
      pendingWhole.clear();

      if (closed) return;
      for (const message of batch) send({ sessionUpdate: "agent_message", message });
    });
  };

  const offDelta = agent.on("delta", ({ chunk, source }) => {
    const reasoning = (chunk as AgentNS.Delta | undefined)?.reasoning?.text;
    if (reasoning !== undefined && reasoning !== "") {
      send({
        sessionUpdate: "agent_thought_chunk",
        messageId: source.message.id,
        content: { type: "text", text: reasoning },
      });
    }
    const text = textOfChunk(chunk);

    if (text !== undefined) {
      send({
        sessionUpdate: "agent_message_chunk",
        messageId: source.message.id,
        content: { type: "text", text },
      });
    }
    if (carriesWholeMessage(chunk)) sendWholeSoon(source.message);
  });

  const offRequestOpen = agent.on("request-open", ({ message }) => {
    send({ sessionUpdate: "_request_open", messageId: message.id });
  });

  let inboxFlushQueued = false;
  const noteInboxChange = (): void => {
    if (inboxFlushQueued) return;
    inboxFlushQueued = true;
    setImmediate(() => {
      inboxFlushQueued = false;

      if (closed) return;
      send({ sessionUpdate: "_inbox", entries: session.inboxEntries() });
    });
  };
  const offInboxAdded = agent.on("inbox-added", noteInboxChange);
  const offInboxTaken = agent.on("inbox-taken", noteInboxChange);
  const offInboxCleared = agent.on("inbox-cleared", noteInboxChange);

  const sendPaused = (side: "input" | "output"): void => {
    send({
      sessionUpdate: "_paused",
      side,
      paused: side === "input" ? agent.isInboxInputPaused : agent.isInboxOutputPaused,
    });
  };
  const offInputPaused = agent.on("inbox-input-paused", () => sendPaused("input"));
  const offInputResumed = agent.on("inbox-input-resumed", () => sendPaused("input"));
  const offOutputPaused = agent.on("inbox-output-paused", () => sendPaused("output"));
  const offOutputResumed = agent.on("inbox-output-resumed", () => sendPaused("output"));

  const sendMessage = (message: AgentNS.Message): void => {
    send({ sessionUpdate: "agent_message", message });
  };

  const offMessageAdded = agent.on("message-added", ({ message }) => {
    if (message.role === AgentNS.Role.User) {
      send({ sessionUpdate: "user_message", message });
      return;
    }
    sendMessage(message);
  });

  const offMessageChanged = agent.on("message-changed", ({ message }) => {
    sendMessage(message);
  });

  const offMessageFinished = agent.on("message-finished", ({ message }) => {
    if (message.role === AgentNS.Role.Assistant) noteTurnReason(message);
    if (message.role === AgentNS.Role.User) return;
    sendMessage(message);
  });

  const offResponseFinished = agent.on("response-finished", ({ message }) => {
    noteTurnReason(message);
    sendMessage(message);
  });

  const offWorking = agent.on("working", () => sendRunning());
  const offPending = agent.on("pending", () => sendPending());
  const offIdle = agent.on("idle", () => sendIdle(undefined));

  const offBatch = session.onTurnEnded((failure) => {
    if (failure === undefined) {

      sendIdle(stopReason ?? "end_turn");
      return;
    }

    sendIdle("error", errorOf(failure));
  });

  const offClosed = session.onClosed(() => {
    closed = true;
    wakeUp();
  });

  const endingFrame = (): SessionUpdateFrame | undefined => {
    try {
      const row = session.row();
      return {
        sessionId,
        update: {
          sessionUpdate: "_session",
          session: row === undefined ? null : sessionViewOf(claims, row),
        },
      };
    } catch (cause) {
      log.warn(
        `Cannot announce the end of the update stream of session "${sessionId}": ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      return undefined;
    }
  };

  const offUpdate = session.onUpdate((update) => send(update));

  if (agent.state === "working") sendRunning();
  else if (agent.state === "pending") sendPending();
  else sendIdle(undefined);

  try {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (closed) {

        const end = endingFrame();
        if (end !== undefined) yield end;
        break;
      }
      await new Promise<void>((resolve) => {
        notify = resolve;

        if (queue.length > 0 || closed) wakeUp();
      });
    }
  } finally {
    offDelta();
    offRequestOpen();
    offInboxAdded();
    offInboxTaken();
    offInboxCleared();
    offInputPaused();
    offInputResumed();
    offOutputPaused();
    offOutputResumed();
    offMessageAdded();
    offMessageChanged();
    offMessageFinished();
    offResponseFinished();
    offWorking();
    offPending();
    offIdle();
    offBatch();
    offClosed();
    offUpdate();
  }
}
