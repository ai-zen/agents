import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { HostError } from "../../app/errors.js";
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
import {
  borrowedSchema,
  mutation,
  query,
  subscription,
  type Controller,
} from "../../app/controller.js";

export const sessionController = {
  "session.create": mutation(
    z.object({
      workspaceId: z.string(),
      agentId: z.string().optional(),
    }),
    z.object({ session: sessionWireRowSchema }),
    async ({ workspaceId, agentId }, { app }) => ({
      session: await app.sessions.createIn(workspaceId, agentId === undefined ? {} : { agentId }),
    }),
  ),
  "session.rename": mutation(
    z.object({ sessionId: z.string(), name: z.string() }),
    z.object({ session: sessionWireRowSchema }),
    ({ sessionId, name }, { app }) => ({ session: app.sessions.rename(sessionId, name) }),
  ),
  "session.pin": mutation(
    z.object({ sessionId: z.string(), pinned: z.boolean().optional() }),
    z.object({ session: sessionWireRowSchema }),
    ({ sessionId, pinned }, { app }) => {
      const row = app.sessions.row(sessionId);
      return {
        session: sessionWireRowOf(
          app.rows.claims("session"),
          app.sessions.patch(sessionId, { pinned: pinned ?? !(row?.pinned ?? false) }),
        ),
      };
    },
  ),
  "session.setModel": mutation(
    z.object({
      sessionId: z.string(),
      modelId: z.string().optional(),

      thinkingLevel: z.string().nullable().optional(),

      level: z.string().nullable().optional(),
    }),
    z.object({ session: sessionWireRowSchema }),
    async ({ sessionId, modelId, thinkingLevel, level }, { app }) => ({
      session: sessionWireRowOf(
        app.rows.claims("session"),
        await app.sessions.setModel(sessionId, {
          modelId,

          thinkingLevel: thinkingLevel === undefined ? level : thinkingLevel,
        }),
      ),
    }),
  ),
  "session.retitle": mutation(
    z.object({ sessionId: z.string() }),
    titleOutcomeSchema,
    async ({ sessionId }, { app }) => retitle(app, sessionId),
  ),
  "session.rewind": mutation(
    z.object({ sessionId: z.string(), messageId: z.string() }),
    z.object({
      content: messageContentSchema,
      removed: z.number(),
    }),
    async ({ sessionId, messageId }, { app }) => app.sessions.rewind(sessionId, messageId),
  ),
  "session.cost": query(
    z.object({ sessionId: z.string() }),
    z.object({
      messages: z.number(),

      assets: z.number(),
    }),
    ({ sessionId }, { app }) => app.sessions.cost(sessionId),
  ),
  "session.delete": mutation(
    z.object({ sessionId: z.string() }),
    z.object({
      messages: z.number(),

      assets: z.number(),
      inbox: z.number(),
      sessions: z.number(),
    }),
    async ({ sessionId }, { app }) => app.sessions.delete(sessionId),
  ),
  "session.wake": mutation(
    z.object({ sessionId: z.string() }),
    z.object({ sessionId: z.string(), alive: z.literal(true) }),
    async ({ sessionId }, { app }) => {
      const session = await app.sessions.wake(sessionId);
      return { sessionId: session.id, alive: true as const };
    },
  ),
  "session.resume": mutation(
    z.object({ sessionId: z.string() }),
    z.object({ sessionId: z.string() }),
    async ({ sessionId }, { app }) => ({
      sessionId: (await app.sessions.resume(sessionId)).id,
    }),
  ),
  "session.list": query(
    z.object({ workspaceId: z.string().optional() }),
    z.object({ sessions: z.array(sessionViewSchema) }),
    async ({ workspaceId }, { app }) => ({
      sessions: await app.sessions.listViews(workspaceId),
    }),
  ),
  "session.push": mutation(
    z.object({
      sessionId: z.string(),

      content: messageContentSchema,

      idempotencyKey: z.string().optional(),

      priority: z.enum(["high", "low"]).optional(),

      source: z.string().optional(),
    }),
    z.object({ sessionId: z.string(), messageId: z.string() }),
    ({ sessionId, content, idempotencyKey, priority, source }, { app }) =>
      app.sessions.pushInto(sessionId, { content, idempotencyKey, priority, source }),
  ),
  "session.inbox": query(
    z.object({ sessionId: z.string() }),
    z.object({
      entries: z.array(inboxEntrySchema),
    }),
    ({ sessionId }, { app }) => {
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
  ),
  "session.clearInbox": mutation(
    z.object({ sessionId: z.string().min(1) }),
    z.object({ cleared: z.number() }),
    async ({ sessionId }, { app }) => {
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
  ),
  "session.cancel": mutation(
    z.object({ sessionId: z.string() }),
    z.object({ ok: z.literal(true), sessionId: z.string() }),
    async ({ sessionId }, { app }) => {
      await app.sessions.cancel(sessionId);
      return { ok: true as const, sessionId };
    },
  ),
  "session.continue": mutation(
    z.object({ sessionId: z.string() }),
    sessionViewSchema,
    async ({ sessionId }, { app }) => {
      const session = await app.sessions.running(sessionId);
      session.agent.resumeInboxOutput();
      return await app.sessions.viewOf(sessionId);
    },
  ),
  "session.gates": mutation(
    z.object({
      sessionId: z.string(),

      inputPaused: z.boolean().optional(),
      outputPaused: z.boolean().optional(),
    }),
    sessionViewSchema,
    async ({ sessionId, inputPaused, outputPaused }, { app }) => {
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
  ),
  "session.close": mutation(
    z.object({ sessionId: z.string() }),
    z.object({ sessionId: z.string() }),
    async ({ sessionId }, { app }) => {
      await app.sessions.close(sessionId);
      return { sessionId };
    },
  ),
  "session.history": query(
    z.object({ sessionId: z.string(), after: z.string().min(1).optional() }),
    z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }),
    async ({ sessionId, after }, { app }) => ({
      messages: await app.sessions.historyOf(sessionId, after),
    }),
  ),
  "session.open": query(
    z.object({ sessionId: z.string() }),
    z.object({
      session: sessionViewSchema,
      messages: z.array(borrowedSchema<AgentNS.Message>()),
      inbox: z.array(inboxEntrySchema),
    }),
    async ({ sessionId }, { app }) => {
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
  ),
  "session.update": subscription(
    z.object({ sessionId: z.string().min(1) }),
    sessionUpdateFrameSchema,
    ({ sessionId }, { app }) => app.sessions.updatesOf(sessionId),
  ),
  "session.watch": subscription(
    z.object({}),
    sessionWatchFrameSchema,
    async function* (_input, { app }) {
      yield* sessionWatch(app);
    },
  ),
} as const satisfies Controller;
