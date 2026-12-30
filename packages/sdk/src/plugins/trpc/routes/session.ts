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

const sessionContextSchema = z.object({
  session_id: z.string(),
  workspace_id: z.string(),
  cwd: z.string(),
  agent_id: z.string(),
  model_id: z.string().nullable(),
  reasoning_level: z.string().nullable(),
  memory_file: z.string(),
  tools: z.array(z.string()),
  skills: z.array(z.string()),
  mcps: z.array(z.string()),
});

export const sessionRoutes = {
  "session.create": hostProcedure
    .input(
      z.object({
        workspace_id: z.string(),
        agent_id: z.string().optional(),
      }),
    )
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      const row = await ctx.app.sessions.createIn(
        input.workspace_id,
        input.agent_id === undefined ? {} : { agent_id: input.agent_id },
      );
      return { session: await ctx.app.sessions.viewOf(row.id) };
    }),
  "session.rename": hostProcedure
    .input(z.object({ session_id: z.string(), name: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.rename(input.session_id, input.name);
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
  "session.pin": hostProcedure
    .input(z.object({ session_id: z.string(), pinned: z.boolean().optional() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.setPinned(input.session_id, input.pinned);
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
  "session.setModel": hostProcedure
    .input(
      z.object({
        session_id: z.string(),
        model_id: z.string().optional(),

        reasoning_level: z.string().nullable().optional(),
      }),
    )
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.setModel(input.session_id, {
        model_id: input.model_id,

        reasoning_level: input.reasoning_level,
      });
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
  "session.retitle": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(
      z.object({
        session: sessionViewSchema,
        why: z.enum(["model-gave-nothing", "row-changed"]).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const outcome = await ctx.app.sessions.retitle(input.session_id);
      const session = await ctx.app.sessions.viewOf(input.session_id);
      return outcome.name === null ? { session, why: outcome.why } : { session };
    }),
  "session.rewind": hostProcedure
    .input(z.object({ session_id: z.string(), message_id: z.string() }))
    .output(
      z.object({
        content: messageContentSchema,
        removed: z.number(),
      }),
    )
    .mutation(({ input, ctx }) => ctx.app.sessions.rewind(input.session_id, input.message_id)),
  "session.cost": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(
      z.object({
        message_count: z.number(),
        asset_count: z.number(),
      }),
    )
    .query(({ input, ctx }) => ctx.app.sessions.cost(input.session_id)),
  "session.delete": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(
      z.object({
        message_count: z.number(),
        asset_count: z.number(),
        inbox_count: z.number(),
        session_count: z.number(),
      }),
    )
    .mutation(({ input, ctx }) => ctx.app.sessions.delete(input.session_id)),
  "session.wake": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.wake(input.session_id);
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
  "session.resume": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.resume(input.session_id);
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
  "session.list": hostProcedure
    .input(z.object({ workspace_id: z.string().optional() }))
    .output(z.object({ sessions: z.array(sessionViewSchema) }))
    .query(async ({ input, ctx }) => ({
      sessions: await ctx.app.sessions.listViews(input.workspace_id),
    })),
  "session.push": hostProcedure
    .input(
      z.object({
        session_id: z.string(),

        content: messageContentSchema,

        idempotency_key: z.string().optional(),

        priority: z.enum(["high", "low"]).optional(),

        source: z.string().optional(),
      }),
    )
    .output(z.object({ session_id: z.string(), message_id: z.string() }))
    .mutation(({ input, ctx }) =>
      ctx.app.sessions.pushInto(input.session_id, {
        content: input.content,
        idempotency_key: input.idempotency_key,
        priority: input.priority,
        source: input.source,
      }),
    ),
  "session.inbox": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(
      z.object({
        entries: z.array(inboxEntrySchema),
      }),
    )
    .query(async ({ input, ctx }) => ({
      entries: await ctx.app.sessions.inboxOf(input.session_id),
    })),
  "session.clearInbox": hostProcedure
    .input(z.object({ session_id: z.string().min(1) }))
    .output(z.object({ cleared: z.number() }))
    .mutation(async ({ input, ctx }) => ({
      cleared: await ctx.app.sessions.clearInbox(input.session_id),
    })),
  "session.cancel": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.cancel(input.session_id);
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
  "session.continue": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => ({
      session: await ctx.app.sessions.continueRun(input.session_id),
    })),
  "session.gates": hostProcedure
    .input(
      z.object({
        session_id: z.string(),

        input_paused: z.boolean().optional(),
        output_paused: z.boolean().optional(),
      }),
    )
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => ({
      session: await ctx.app.sessions.setGates(input.session_id, {
        input_paused: input.input_paused,
        output_paused: input.output_paused,
      }),
    })),
  "session.close": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => {
      await ctx.app.sessions.close(input.session_id);
      return { session: await ctx.app.sessions.viewOf(input.session_id) };
    }),
  "session.gc": hostProcedure
    .input(z.void())
    .output(z.object({ reclaimed: z.number() }))
    .mutation(async ({ ctx }) => ({ reclaimed: (await ctx.app.sessions.gc()).length })),
  "session.attend": hostProcedure
    .input(z.object({ session_id: z.string(), attended: z.boolean() }))
    .output(sessionResult)
    .mutation(async ({ input, ctx }) => ({
      session: await ctx.app.sessions.setAttended(input.session_id, input.attended, ctx.signal),
    })),
  "session.history": hostProcedure
    .input(z.object({ session_id: z.string(), after: z.string().min(1).optional() }))
    .output(z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }))
    .query(async ({ input, ctx }) => ({
      messages: await ctx.app.sessions.historyOf(input.session_id, input.after),
    })),
  "session.context": hostProcedure
    .input(z.object({ session_id: z.string().min(1) }))
    .output(z.object({ context: sessionContextSchema }))
    .query(async ({ input, ctx }) => ({
      context: await ctx.app.sessions.contextOf(input.session_id),
    })),
  "session.open": hostProcedure
    .input(z.object({ session_id: z.string() }))
    .output(
      z.object({
        session: sessionViewSchema,
        messages: z.array(borrowedSchema<AgentNS.Message>()),
        inbox: z.array(inboxEntrySchema),
      }),
    )
    .query(({ input, ctx }) => ctx.app.sessions.open(input.session_id)),
  "session.update": hostStream(sessionUpdateFrameSchema)
    .input(z.object({ session_id: z.string().min(1) }))
    .subscription(({ input, ctx }) => ctx.app.sessions.updatesOf(input.session_id)),
  "session.watch": hostStream(sessionWatchFrameSchema)
    .input(z.void())
    .subscription(({ ctx }) => ctx.app.sessions.watchAll()),
  "session.runOnce": hostProcedure
    .input(
      z.object({
        cwd: z.string().min(1),
        agent_id: z.string().min(1),
        content: z.union([z.string(), z.array(borrowedSchema<AgentNS.MessageContentSection>())]),
        message_id: z.string().optional(),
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
