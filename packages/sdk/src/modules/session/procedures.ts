import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { HostError } from "../../link/hostError.js";
import {
  sessionViewOf,
  sessionViewSchema,
  sessionWireRowOf,
  sessionWireRowSchema,
} from "./records.js";
import { resolveSession } from "./resolve.js";
import { retitle, titleOutcomeSchema } from "./title.js";
import {
  inboxEntriesOf,
  inboxEntrySchema,
  messageContentSchema,
  sessionUpdateFrameSchema,
} from "./updates.js";
import { sessionWatch, sessionWatchFrameSchema } from "./watch.js";

export const sessionProcedures = {
  "session.create": procedure({
    kind: "mutation",
    input: z.object({
      workspaceId: z.string(),
      agentId: z.string().optional(),
    }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
  "session.rename": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string(), name: z.string() }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
  "session.pin": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string(), pinned: z.boolean().optional() }),
    output: z.object({ session: sessionWireRowSchema }),
  }),

  "session.setModel": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),
      modelId: z.string().optional(),

      thinkingLevel: z.string().nullable().optional(),

      level: z.string().nullable().optional(),
    }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
  "session.retitle": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: titleOutcomeSchema,
  }),
  "session.rewind": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string(), messageId: z.string() }),
    output: z.object({

      content: messageContentSchema,
      removed: z.number(),
    }),
  }),
  "session.cost": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.object({
      messages: z.number(),

      assets: z.number(),
    }),
  }),

  "session.delete": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({
      messages: z.number(),

      assets: z.number(),
      inbox: z.number(),
      sessions: z.number(),
    }),
  }),
  "session.wake": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string(), alive: z.literal(true) }),
  }),
  "session.resume": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string() }),
  }),
  "session.list": procedure({
    kind: "query",
    input: z.object({ workspaceId: z.string().optional() }),
    output: z.object({ sessions: z.array(sessionViewSchema) }),
  }),
  "session.push": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),

      content: messageContentSchema,

      idempotencyKey: z.string().optional(),

      priority: z.enum(["high", "low"]).optional(),

      source: z.string().optional(),
    }),

    output: z.object({ sessionId: z.string(), messageId: z.string() }),
  }),
  "session.inbox": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.object({
      entries: z.array(inboxEntrySchema),
    }),
  }),
  "session.clearInbox": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ cleared: z.number() }),
  }),

  "session.cancel": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ ok: z.literal(true), sessionId: z.string() }),
  }),

  "session.continue": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: sessionViewSchema,
  }),

  "session.gates": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),

      inputPaused: z.boolean().optional(),
      outputPaused: z.boolean().optional(),
    }),
    output: sessionViewSchema,
  }),

  "session.close": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string() }),
  }),
  "session.history": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string(), after: z.string().min(1).optional() }),
    output: z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }),
  }),

  "session.open": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.object({
      session: sessionViewSchema,
      messages: z.array(borrowedSchema<AgentNS.Message>()),
      inbox: z.array(inboxEntrySchema),
    }),
  }),
  "session.update": procedure({
    kind: "subscription",
    input: z.object({ sessionId: z.string().min(1) }),
    output: sessionUpdateFrameSchema,
  }),

  "session.watch": procedure({
    kind: "subscription",
    input: z.object({}),
    output: sessionWatchFrameSchema,
  }),
} as const;

export function sessionHandlers(app: App): HandlersOf<typeof sessionProcedures> {
  return {

    "session.create": async ({ workspaceId, agentId }) => ({
      session: await app.sessions.createIn(workspaceId, agentId === undefined ? {} : { agentId }),
    }),

    "session.rename": ({ sessionId, name }) => ({ session: app.sessions.rename(sessionId, name) }),

    "session.pin": ({ sessionId, pinned }) => {
      const row = app.sessions.row(sessionId);
      return {
        session: sessionWireRowOf(
          app.rows.claims("session"),
          app.sessions.patch(sessionId, { pinned: pinned ?? !(row?.pinned ?? false) }),
        ),
      };
    },

    "session.setModel": async ({ sessionId, modelId, thinkingLevel, level }) => ({
      session: sessionWireRowOf(
        app.rows.claims("session"),
        await app.sessions.setModel(sessionId, {
          modelId,

          thinkingLevel: thinkingLevel === undefined ? level : thinkingLevel,
        }),
      ),
    }),

    "session.retitle": async ({ sessionId }) => retitle(app, sessionId),

    "session.rewind": async ({ sessionId, messageId }) => app.sessions.rewind(sessionId, messageId),

    "session.cost": ({ sessionId }) => app.sessions.cost(sessionId),

    "session.delete": async ({ sessionId }) => app.sessions.delete(sessionId),

    "session.wake": async ({ sessionId }) => {
      const session = await app.sessions.wake(sessionId);
      return { sessionId: session.id, alive: true };
    },

    "session.resume": async ({ sessionId }) => ({
      sessionId: (await app.sessions.resume(sessionId)).id,
    }),

    "session.list": async ({ workspaceId }) => ({
      sessions: await app.sessions.listViews(workspaceId),
    }),

    "session.cancel": async ({ sessionId }) => {
      await app.sessions.cancel(sessionId);
      return { ok: true, sessionId };
    },

    "session.continue": async ({ sessionId }) => {
      const session = await app.sessions.running(sessionId);
      session.agent.resumeInboxOutput();
      return await app.sessions.viewOf(sessionId);
    },

    "session.gates": async ({ sessionId, inputPaused, outputPaused }) => {
      if (inputPaused === undefined && outputPaused === undefined) {
        throw new HostError(
          "invalid-params",
          "input-invalid",
          `会话「${sessionId}」改不了两道闸：inputPaused 与 outputPaused 一个都没给`,
          { entity: "session", sessionId },
        );
      }
      const session = await app.sessions.running(sessionId);

      if (inputPaused !== undefined) {
        if (inputPaused) session.agent.pauseInboxInput();
        else session.agent.resumeInboxInput();
      }
      if (outputPaused !== undefined) {
        if (outputPaused) session.agent.pauseInboxOutput();
        else session.agent.resumeInboxOutput();
      }
      return await app.sessions.viewOf(sessionId);
    },

    "session.close": async ({ sessionId }) => {
      await app.sessions.close(sessionId);
      return { sessionId };
    },

    "session.push": ({ sessionId, content, idempotencyKey, priority, source }) =>
      app.sessions.pushInto(sessionId, { content, idempotencyKey, priority, source }),

    "session.inbox": ({ sessionId }) => {
      if (app.sessions.row(sessionId) === undefined) {
        throw new HostError(
          "not-found",
          "session-missing",
          `读不出会话「${sessionId}」的排队区：库上没有这一行`,
          { entity: "session", sessionId },
        );
      }
      return {
        entries: inboxEntriesOf(app.store.sessionInbox.listBySession(sessionId)),
      };
    },

    "session.clearInbox": async ({ sessionId }) => {
      if (app.sessions.row(sessionId) === undefined) {
        throw new HostError(
          "not-found",
          "session-missing",
          `清不了会话「${sessionId}」的排队区：库上没有这一行`,
          { entity: "session", sessionId },
        );
      }
      const live = app.sessions.get(sessionId);
      const session =
        live === undefined
          ? undefined
          : await app.sessions.liveIfAssembled(
              sessionId,
              live,
              "its queued messages cannot be dropped from the queue it holds (the stored rows are cleared anyway)",
            );
      if (session === undefined) return { cleared: app.store.sessionInbox.clear(sessionId) };
      return { cleared: session.clearInbox() };
    },

    "session.history": async ({ sessionId, after }) => ({
      messages: await app.sessions.historyOf(sessionId, after),
    }),

    "session.open": async ({ sessionId }) => {
      const resolved = await resolveSession(app.sessions, sessionId);
      if (resolved === undefined) {
        throw new HostError(
          "not-found",
          "session-missing",
          `打不开会话「${sessionId}」：库上没有这一行`,
          { entity: "session", sessionId },
        );
      }
      return {
        session: sessionViewOf(app.rows.claims("session"), resolved.row, resolved.session),
        messages: await app.sessions.historyOf(sessionId),
        inbox: inboxEntriesOf(app.store.sessionInbox.listBySession(sessionId)),
      };
    },

    "session.update": ({ sessionId }) => app.sessions.updatesOf(sessionId),

    "session.watch": async function* () {
      yield* sessionWatch(app);
    },
  };
}
