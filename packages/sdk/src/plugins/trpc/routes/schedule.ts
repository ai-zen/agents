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
    .query(({ ctx }) => ({ schedules: ctx.app.schedules.list() })),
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
    .mutation(({ input, ctx }) => ({
      schedule: ctx.app.schedules.create({ ...input, created_by: null }),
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
    .mutation(({ input, ctx }) => {
      const { id, ...changes } = input;
      return { schedule: ctx.app.schedules.update(id, changes) };
    }),
  "schedule.delete": hostProcedure
    .input(z.object({ id: z.string() }))
    .output(z.object({ changed: z.boolean() }))
    .mutation(({ input, ctx }) => ({ changed: ctx.app.schedules.delete(input.id) })),
} as const satisfies HostRoutes;
