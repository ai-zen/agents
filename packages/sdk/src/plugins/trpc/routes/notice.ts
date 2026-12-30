import { z } from "zod";

import { noticeRowSchema } from "../../notice/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const noticeRoutes = {
  "notice.list": hostProcedure
    .input(z.object({ session_id: z.string().optional() }))
    .output(z.object({ notices: z.array(noticeRowSchema) }))
    .query(async ({ input, ctx }) => ({ notices: await ctx.app.notices.list(input.session_id) })),
  "notice.clear": hostProcedure
    .input(z.object({ session_id: z.string().optional() }))
    .output(z.object({ cleared: z.number() }))
    .mutation(async ({ input, ctx }) => ({
      cleared: await ctx.app.notices.clear(input.session_id),
    })),
  "notice.delete": hostProcedure
    .input(z.object({ noticeId: z.string() }))
    .output(z.object({ changed: z.boolean() }))
    .mutation(async ({ input, ctx }) => ({
      changed: (await ctx.app.notices.clearOne(input.noticeId)) !== undefined,
    })),
} as const satisfies HostRoutes;
