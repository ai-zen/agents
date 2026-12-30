import { z } from "zod";

import {
  scheduleMissedSchema,
  scheduleRowSchema,
  scheduleRuleInputSchema,
  scheduleTargetSchema,
} from "../../schedules/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const scheduleResult = z.object({ schedule: scheduleRowSchema });

export const scheduleRoutes = {
  "schedule.list": hostProcedure
    .input(z.void())
    .output(z.object({ schedules: z.array(scheduleRowSchema) }))
    .query(async ({ ctx }) => ({ schedules: await ctx.app.schedules.list() })),
  "schedule.create": hostProcedure
    .input(
      z.object({
        target: scheduleTargetSchema,
        message: z.string(),
        rule: scheduleRuleInputSchema,
        missed: scheduleMissedSchema.optional(),
        enabled: z.boolean().optional(),
      }),
    )
    .output(scheduleResult)
    .mutation(async ({ input, ctx }) => ({
      schedule: await ctx.app.schedules.create({ ...input, created_by: null }),
    })),
  "schedule.update": hostProcedure
    .input(
      z.object({
        id: z.string(),
        target: scheduleTargetSchema.optional(),
        message: z.string().optional(),
        rule: scheduleRuleInputSchema.optional(),
        missed: scheduleMissedSchema.optional(),
        enabled: z.boolean().optional(),
      }),
    )
    .output(scheduleResult)
    .mutation(async ({ input, ctx }) => {
      const { id, ...changes } = input;
      return { schedule: await ctx.app.schedules.update(id, changes) };
    }),
  "schedule.delete": hostProcedure
    .input(z.object({ id: z.string() }))
    .output(z.object({ changed: z.boolean() }))
    .mutation(async ({ input, ctx }) => ({
      changed: await ctx.app.schedules.delete(input.id),
    })),
} as const satisfies HostRoutes;
