import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { sessionViewSchema } from "../../session/records.js";
import {
  inboxEntrySchema,
  messageContentSchema,
  sessionUpdateFrameSchema,
} from "../../session/updates.js";
import { sessionWatchFrameSchema } from "../../session/watch.js";
import { borrowedSchema } from "../schema.js";
import { hostProcedure, hostStream, type HostRoutes } from "../t.js";

const sessionResult = z.object({ session: sessionViewSchema });

export const sessionRoutes = {
  "session.create": hostProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        agentId: z.string().optional(),
      }),
    )
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      const row = await ctx.app.sessions.createIn(
        input.workspaceId,
        input.agentId === undefined ? {} : { agentId: input.agentId },
      );
      return { session: await ctx.app.sessions.viewOf(row.id) };
    }),
  "session.rename": hostProcedure
    .input(z.object({ sessionId: z.string(), name: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      ctx.app.sessions.rename(input.sessionId, input.name);
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
  "session.pin": hostProcedure
    .input(z.object({ sessionId: z.string(), pinned: z.boolean().optional() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      ctx.app.sessions.setPinned(input.sessionId, input.pinned);
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
  "session.setModel": hostProcedure
    .input(
      z.object({
        sessionId: z.string(),
        modelId: z.string().optional(),

        thinkingLevel: z.string().nullable().optional(),

        level: z.string().nullable().optional(),
      }),
    )
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.setModel(input.sessionId, {
        modelId: input.modelId,

        thinkingLevel: input.thinkingLevel === undefined ? input.level : input.thinkingLevel,
      });
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
  "session.retitle": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(
      z.object({
        session: sessionViewSchema,
        why: z.enum(["model-gave-nothing", "row-changed"]).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const outcome = await ctx.app.sessions.retitle(input.sessionId);
      const session = await ctx.app.sessions.viewOf(input.sessionId);
      return outcome.name === null ? { session, why: outcome.why } : { session };
    }),
  "session.rewind": hostProcedure
    .input(z.object({ sessionId: z.string(), messageId: z.string() }))
    .output(
      z.object({
        content: messageContentSchema,
        removed: z.number(),
      }),
    )
    .mutation(({ input, ctx }) => ctx.app.sessions.rewind(input.sessionId, input.messageId)),
  "session.cost": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(
      z.object({
        messages: z.number(),

        assets: z.number(),
      }),
    )
    .query(({ input, ctx }) => ctx.app.sessions.cost(input.sessionId)),
  "session.delete": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(
      z.object({
        messages: z.number(),

        assets: z.number(),
        inbox: z.number(),
        sessions: z.number(),
      }),
    )
    .mutation(({ input, ctx }) => ctx.app.sessions.delete(input.sessionId)),
  "session.wake": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.wake(input.sessionId);
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
  "session.resume": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.resume(input.sessionId);
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
  "session.list": hostProcedure
    .input(z.object({ workspaceId: z.string().optional() }))
    .output(z.object({ sessions: z.array(sessionViewSchema) }))
    .query(async ({ input, ctx }) => ({
      sessions: await ctx.app.sessions.listViews(input.workspaceId),
    })),
  "session.push": hostProcedure
    .input(
      z.object({
        sessionId: z.string(),

        content: messageContentSchema,

        idempotencyKey: z.string().optional(),

        priority: z.enum(["high", "low"]).optional(),

        source: z.string().optional(),
      }),
    )
    .output(z.object({ sessionId: z.string(), messageId: z.string() }))
    .mutation(({ input, ctx }) =>
      ctx.app.sessions.pushInto(input.sessionId, {
        content: input.content,
        idempotencyKey: input.idempotencyKey,
        priority: input.priority,
        source: input.source,
      }),
    ),
  "session.inbox": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(
      z.object({
        entries: z.array(inboxEntrySchema),
      }),
    )
    .query(({ input, ctx }) => ({ entries: ctx.app.sessions.inboxOf(input.sessionId) })),
  "session.clearInbox": hostProcedure
    .input(z.object({ sessionId: z.string().min(1) }))
    .output(z.object({ cleared: z.number() }))
    .mutation(async ({ input, ctx }) => ({
      cleared: await ctx.app.sessions.clearInbox(input.sessionId),
    })),
  "session.cancel": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.cancel(input.sessionId);
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
  "session.continue": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => ({
      session: await ctx.app.sessions.continueRun(input.sessionId),
    })),
  "session.gates": hostProcedure
    .input(
      z.object({
        sessionId: z.string(),

        inputPaused: z.boolean().optional(),
        outputPaused: z.boolean().optional(),
      }),
    )
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => ({
      session: await ctx.app.sessions.setGates(input.sessionId, {
        inputPaused: input.inputPaused,
        outputPaused: input.outputPaused,
      }),
    })),
  "session.close": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.close(input.sessionId);
      return { session: await ctx.app.sessions.viewOf(input.sessionId) };
    }),
  "session.history": hostProcedure
    .input(z.object({ sessionId: z.string(), after: z.string().min(1).optional() }))
    .output(z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }))
    .query(async ({ input, ctx }) => ({
      messages: await ctx.app.sessions.historyOf(input.sessionId, input.after),
    })),
  "session.open": hostProcedure
    .input(z.object({ sessionId: z.string() }))
    .output(
      z.object({
        session: sessionViewSchema,
        messages: z.array(borrowedSchema<AgentNS.Message>()),
        inbox: z.array(inboxEntrySchema),
      }),
    )
    .query(({ input, ctx }) => ctx.app.sessions.open(input.sessionId)),
  "session.update": hostStream(sessionUpdateFrameSchema)
    .input(z.object({ sessionId: z.string().min(1) }))
    .subscription(({ input, ctx }) => ctx.app.sessions.updatesOf(input.sessionId)),
  "session.watch": hostStream(sessionWatchFrameSchema)
    .input(z.void())
    .subscription(({ ctx }) => ctx.app.sessions.watchAll()),
  "session.runOnce": hostProcedure
    .input(
      z.object({
        cwd: z.string().min(1),
        agentId: z.string().min(1),
        content: z.union([z.string(), z.array(borrowedSchema<AgentNS.MessageContentSection>())]),
        messageId: z.string().optional(),
      }),
    )
    .output(z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }))
    .mutation(({ input, ctx }) =>
      ctx.app.sessions.runOnce({
        ...input,
        ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      }),
    ),
} as const satisfies HostRoutes;
