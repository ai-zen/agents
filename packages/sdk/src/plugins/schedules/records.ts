import { z } from "zod";

export const scheduleTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), session_id: z.string() }),
  z.object({
    kind: z.literal("new-session"),
    workspace_id: z.string(),
    agent_id: z.string().nullable(),
  }),
]);

export const scheduleRuleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("at"), at: z.number() }),
  z.object({ kind: z.literal("every"), every: z.number().int().positive() }),
  z.object({ kind: z.literal("cron"), expr: z.string(), tz: z.string() }),
]);

export const scheduleRuleInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("at"), at: z.number() }),
  z.object({ kind: z.literal("every"), every: z.number() }),
  z.object({
    kind: z.literal("cron"),
    expr: z.string(),
    tz: z.string().nullable().optional(),
  }),
]);

export const scheduleMissedSchema = z.enum(["once", "skip"]);

export const scheduleStatusSchema = z.enum(["ok", "error", "skipped"]);

export const scheduleRowSchema = z.object({
  id: z.string(),
  target: scheduleTargetSchema,
  message: z.string(),
  rule: scheduleRuleSchema,
  missed: scheduleMissedSchema,
  enabled: z.boolean(),
  created_by: z.string().nullable(),
  next_run_at: z.number().nullable(),
  last_run_at: z.number().nullable(),
  last_status: scheduleStatusSchema.nullable(),
  last_error: z.string().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
});

export type ScheduleTarget = z.infer<typeof scheduleTargetSchema>;
export type ScheduleRule = z.infer<typeof scheduleRuleSchema>;
export type ScheduleRuleInput = z.infer<typeof scheduleRuleInputSchema>;
export type ScheduleMissed = z.infer<typeof scheduleMissedSchema>;
export type ScheduleStatus = z.infer<typeof scheduleStatusSchema>;
export type ScheduleRow = z.infer<typeof scheduleRowSchema>;
