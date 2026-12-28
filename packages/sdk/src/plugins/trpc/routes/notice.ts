import { z } from "zod";

import { noticeRowSchema } from "../../notice/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const noticeRoutes = {
  "notice.list": hostProcedure
    .input(z.object({ session_id: z.string().optional() }))
    .output(z.object({ notices: z.array(noticeRowSchema) }))
    .query(({ input, ctx }) => ({ notices: ctx.app.notices.list(input.session_id) })),
  "notice.clear": hostProcedure
    .input(z.object({ session_id: z.string().optional() }))
    .output(z.object({ cleared: z.number() }))
    .mutation(({ input, ctx }) => ({ cleared: ctx.app.notices.clear(input.session_id) })),
  "notice.delete": hostProcedure
    .input(z.object({ noticeId: z.string() }))
    .output(z.object({ changed: z.boolean() }))
    .mutation(({ input, ctx }) => ({
      changed: ctx.app.notices.clearOne(input.noticeId) !== undefined,
    })),
} as const satisfies HostRoutes;
